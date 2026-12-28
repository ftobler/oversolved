/**
 * The fix toggle against the REAL mate solver. The editor bakes the solved poses
 * and solves again when a part is fixed or unfixed, so a solver that let a
 * satisfied assembly slide would make the view jump on that click. Nothing here
 * is fixed at first, which leaves the whole assembly free to drift: the case
 * the toggle once skipped its solve for.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { solveAssembly } from '../solveAssembly'
import { bundleCachePut, resetBundleDbConnection } from '../bundleCache'
import { loadPkgNodeExport, PKG_MATE } from '../../wasm-kernel/loadPkgNode'
import { BUNDLE_SCHEMA, type PartBundle } from '../partBundle'
import type { AssemblyDoc, AssemblyFeature, MateKind, Transform3D } from '../../types/cad'
import type { RelayService } from '../worker/solverProtocol'
import { setInstanceFixedFromSolved } from '../../utils/assemblyMutations'
import { mateSpecs, partSpecs } from '../../utils/assemblySolveInput'

const solveMate = loadPkgNodeExport<(input: Uint8Array) => Uint8Array>('solve_mate_bytes', PKG_MATE)
const describeReal = solveMate ? describe : describe.skip

const HANDLES = ['p0', 'p1', 'p2', 'p3', 'p4'] as const
const revs = Object.fromEntries(HANDLES.map(handle => [`doc-${handle}`, '1']))

const relay: RelayService = {
  requestPartDoc: async () => ({ kind: 'part', features: [] }),
  requestBuildBundle: async () => { throw new Error('should not build: bundles are pre-cached') },
}

// A face and a bore, both off the part's origin and not parallel, so a rotation
// that creeps also shows as a translation.
function bundle(doc_id: string, scale: number): PartBundle {
  return {
    doc_id,
    content_hash: '1',
    schema: BUNDLE_SCHEMA,
    bodies: [{
      mesh: {
        vertices: new Float32Array([0, 0, 0, scale, 0, 0, 0, scale, 0]),
        indices: new Uint32Array([0, 1, 2]),
        faceIdsPerTriangle: new Uint32Array([0]),
      },
      edges: [],
      entityAnchors: { faces: [], edges: [], vertices: [] },
    }],
    anchors: {
      face: {
        kind: 'plane', point: [0.3 * scale, 0.2 * scale, 0.5 * scale], axis: [0, 0, 1],
        geom_hash: '@gdf|face', created_by: 'feat1',
      },
      bore: {
        kind: 'cylinder', point: [-0.4 * scale, 0.1 * scale, 0], axis: [0, 1, 0],
        geom_hash: '@gdf|bore', created_by: 'feat1',
      },
    },
  }
}

/** A pose tilted about a skew axis, a different one per part. */
function tilted(index: number, scale: number): Transform3D {
  const axis = [1 + index, 2 - index, 0.5 + 0.3 * index]
  const length = Math.hypot(axis[0], axis[1], axis[2])
  const half = (0.3 + 0.25 * index) / 2
  const s = Math.sin(half) / length
  return {
    tx: 1.3 * index * scale, ty: -0.7 * index * scale, tz: 0.4 * index * scale,
    qx: axis[0] * s, qy: axis[1] * s, qz: axis[2] * s, qw: Math.cos(half),
  }
}

function mate(id: string, kind: MateKind, a: string, b: string, anchor: string, offset?: number): AssemblyFeature {
  return {
    id, kind: 'mate',
    mate: { kind, ref_a: { part: a, anchor }, ref_b: { part: b, anchor }, ...(offset !== undefined && { offset }) },
  }
}

/** A chain through every mate kind that leaves freedom, with nothing fixed. */
function chain(scale: number): AssemblyDoc {
  return {
    kind: 'assembly',
    features: [
      ...HANDLES.map((handle, index): AssemblyFeature => ({
        id: `inst_${handle}`, kind: 'part_instance',
        instance: { handle, doc_id: `doc-${handle}`, doc_rev: 1, transform: tilted(index, scale) },
      })),
      mate('m1', 'rotating', 'p0', 'p1', 'bore'),
      mate('m2', 'spherical', 'p1', 'p2', 'face'),
      mate('m3', 'sliding', 'p2', 'p3', 'bore'),
      mate('m4', 'parallel_plane_distance', 'p3', 'p4', 'face', 0.25 * scale),
    ],
  }
}

const solve = (doc: AssemblyDoc) => solveAssembly(partSpecs(doc), revs, mateSpecs(doc), relay, solveMate!)
type Solved = Awaited<ReturnType<typeof solve>>

// The editor bakes every pose on screen; a headless run bakes only the parts the
// solve reported as moved, so the rest keep their authored seeds.
const BAKES: readonly [string, (last: Solved) => ReadonlySet<string> | undefined][] = [
  ['every pose', () => undefined],
  ['the moved poses', last => new Set(last.movedParts)],
]

/** The largest pose change of any part, in part sizes and quaternion units.
 *  Read beside `movedParts`, so the solver's own report is not the only witness. */
function drift(before: Solved, after: Solved, scale: number): number {
  return Math.max(...HANDLES.flatMap(handle => {
    const a = before.transforms[handle]
    const b = after.transforms[handle]
    return [
      Math.hypot(a.tx - b.tx, a.ty - b.ty, a.tz - b.tz) / scale,
      Math.hypot(a.qx - b.qx, a.qy - b.qy, a.qz - b.qz, a.qw - b.qw),
    ]
  }))
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  resetBundleDbConnection()
})

describeReal('fixing or unfixing a part moves nothing', () => {
  const cases = BAKES.flatMap(([baked, moved]) => [1, 100, 2000].map(scale => ({ baked, moved, scale })))
  for (const { baked, moved, scale } of cases) {
    it(`holds every part of a floating assembly at scale ${scale}, baking ${baked}`, async () => {
      const toggle = (doc: AssemblyDoc, handle: string, fixed: boolean, last: Solved) =>
        setInstanceFixedFromSolved(doc, handle, fixed, last.transforms, moved(last))
      for (const handle of HANDLES) await bundleCachePut(bundle(`doc-${handle}`, scale))
      const placed = chain(scale)
      const first = await solve(placed)
      // The seeds violate the mates, so the solve had real work to do and the
      // checks below cannot pass on an assembly that never moved.
      expect(first.status.verdict).toBe('underconstrained')
      expect(first.movedParts?.length).toBeGreaterThan(0)

      for (const handle of HANDLES) {
        const fixedDoc = toggle(placed, handle, true, first)
        const fixed = await solve(fixedDoc)
        expect(fixed.movedParts, `fixing ${handle}`).toEqual([])
        expect(drift(first, fixed, scale), `fixing ${handle}`).toBeLessThan(1e-9)
        expect(fixed.status.freeDof?.[handle]).toBe(0)

        const freed = await solve(toggle(fixedDoc, handle, false, fixed))
        expect(freed.movedParts, `unfixing ${handle}`).toEqual([])
        expect(drift(first, freed, scale), `unfixing ${handle}`).toBeLessThan(1e-9)
        expect(freed.status.freeDof).toEqual(first.status.freeDof)
      }
    })
  }
})
