// @vitest-environment node
//
// A face the clean step (UnifySameDomain) merges out of a target face and a
// tool face keeps the TARGET's name, as the raw boolean level already does.
//
// Since a hole's cutter carries names of its own, a cut whose new face is
// coplanar with, and touches, an existing face hands the merged face two named
// sources. Keeping whichever source came first in the raw result's face order
// let the hole's uuid replace the existing face's, so a stored pick on that face
// broke, and which name won hung on OCC explorer order.
//
// Skips when the OCC build or the Rust solver is absent.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../loadOcc'
import { SharedHarness } from '../sharedHarness'
import { setSketchSolver, resetSketchSolver } from '../../features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { parseAncestry } from '../../query'
import { DisposeScope, drainList } from '../disposeScope'
import { HandleTable } from '../handleTable'
import { buildExtrudedProfile } from '../shapes'
import { canonicalEdges } from '../partNames'
import {
  makeBox, makeBoxAt, makeCylinder, makeCylinderWithFaces,
} from '../primitives'
import {
  booleanWithDiff,
  booleanWithHistory,
  booleanWithHistoryMany,
  cleanWithHistory,
  composeDiffThroughClean,
  composeOriginThroughClean,
  type FaceOrigin,
} from '../booleans'
import type { BrepDiff } from '../../types3d'
import type { OccHistory, OccModule, OccShape, OccSubShape } from '../occTypes'
import { noProgress } from '../defaultArgs'
import type { Vec3 } from '../primitives'

const oc = await loadOcc()
const solveBytes = loadSolver()

// The kernel step underneath the document cases: the raw result happens to list
// the target's faces first, so a document build cannot show which source a merge
// prefers. Feeding the same origin list in both orders can.
describe.skipIf(!oc)('composeOriginThroughClean prefers the target source (real OCC)', () => {
  it('a merged face picks its target source whatever order the origin lists it in', () => {
    const occ = oc!
    const scope = new DisposeScope()
    try {
      // The step of the document case below: z 0..10 for x < 10, z 5..10 for x > 10.
      const slab = scope.track(makeBox(occ, scope, 20, 10, 10))
      const notch = scope.track(makeBoxAt(occ, scope, [10, 0, 0], 10, 10, 5))
      const step = scope.track(booleanWithDiff(occ, scope, slab, notch, 'cut').shape)
      const drill = scope.track(makeCylinderWithFaces(occ, scope, [10, 5, 0], [0, 0, 1], 1, 5).shape)
      const raw = booleanWithHistory(occ, scope, step, drill, 'cut')
      scope.track(raw.shape)
      const { shape: cleaned, history } = cleanWithHistory(occ, scope, raw.shape)
      scope.track(cleaned)
      // The floor half disc and the lower level face fold into one: a target and
      // a tool source for one cleaned face.
      expect(raw.faceOrigin.some((o) => o.fromTool), 'the raw result keeps a tool face').toBe(true)

      const forward = composeOriginThroughClean(occ, scope, raw.faceOrigin, history, cleaned)
      const reversed = composeOriginThroughClean(occ, scope, [...raw.faceOrigin].reverse(), history, cleaned)
      expect(reversed).toHaveLength(forward.length)
      for (const f of forward) {
        const r = reversed.find((o) => o.output.IsSame(f.output))
        expect(r, 'every cleaned face has an origin in both orders').toBeDefined()
        expect(r!.fromTool, 'the same side wins in both orders').toBe(f.fromTool)
        expect(r!.source.IsSame(f.source), 'the same source wins in both orders').toBe(true)
      }
    } finally {
      scope.dispose()
    }
  })
})

type Spec = { features: Array<Record<string, unknown>> }

function rectSketch(sketchId: string, w: number, h: number, ox = 0, oy = 0) {
  return {
    id: sketchId, kind: 'sketch', label: 'Rectangle', plane: '@builtin_plane_front',
    entities: [
      { id: 'bottom', kind: 'line' }, { id: 'right', kind: 'line' },
      { id: 'top', kind: 'line' }, { id: 'left', kind: 'line' },
    ],
    initial: {
      bottom: [ox, oy, ox + w, oy], right: [ox + w, oy, ox + w, oy + h],
      top: [ox + w, oy + h, ox, oy + h], left: [ox, oy + h, ox, oy],
    },
    constraints: [
      { id: 'c1', kind: 'coincident', a: { entity: 'bottom', point: 'end' }, b: { entity: 'right', point: 'start' } },
      { id: 'c2', kind: 'coincident', a: { entity: 'right', point: 'end' }, b: { entity: 'top', point: 'start' } },
      { id: 'c3', kind: 'coincident', a: { entity: 'top', point: 'end' }, b: { entity: 'left', point: 'start' } },
      { id: 'c4', kind: 'coincident', a: { entity: 'left', point: 'end' }, b: { entity: 'bottom', point: 'start' } },
    ],
  }
}

describe.skipIf(!oc || !solveBytes)('a clean-merged face keeps the target name (real OCC + Rust solver)', () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })

  const mesh = (spec: Spec) => h.part(h.run(spec), 'body_ex1').mesh as {
    face_data: Array<{ centroid: number[]; normal: number[]; area?: number }>
    face_uuids: (string | null)[]
    face_queries: string[]
  }

  /** The uuids of the body's faces lying in the plane z = `z` and facing -z
   *  (test-side only: it pairs one face across two documents, it identifies
   *  nothing in the kernel). */
  function downFacingAt(spec: Spec, z: number): Array<{ uuid: string | null; area: number | undefined }> {
    const m = mesh(spec)
    return m.face_data.flatMap((fd, i) =>
      Math.abs(fd.centroid[2] - z) < 1e-6 && fd.normal[2] < -0.999 ? [{ uuid: m.face_uuids[i], area: fd.area }] : [])
  }

  // A step drilled from its upper level (z=0 here, the drill runs +z) down to the
  // lower level's plane (z=5), straddling the step edge: the half of the floor
  // under the upper level is coplanar with the lower level face and touches it,
  // so the clean folds the two into one face. Both mirror images of the step are
  // built, because which source the raw result lists first follows OCC's explorer
  // order, and the name must not.
  for (const lowerSide of ['right', 'left'] as const) {
    it(`a blind hole floor merged into an existing step face (lower level on the ${lowerSide})`, () => {
      const step: Spec = { features: [
        rectSketch('sk1', 20, 10),
        { id: 'ex1', kind: 'extrude', sketch: '$sk1', distance: 10, direction: 'normal', operation: 'new' },
        rectSketch('sk2', 10, 10, lowerSide === 'right' ? 10 : 0, 0),
        { id: 'ex2', kind: 'extrude', sketch: '$sk2', distance: 5, direction: 'normal', operation: 'cut' },
      ] }
      const drilled: Spec = { features: [
        ...step.features,
        {
          id: 'skh', kind: 'sketch', label: 'Drill site', plane: '@builtin_plane_front',
          entities: [{ id: 'p1', kind: 'point' }], initial: { p1: [10, 5] }, constraints: [],
        },
        { id: 'hole1', kind: 'hole', hole: { sketch: '@skh', diameter: 2, depth: 5, target: 'body_ex1' } },
      ] }
      const before = downFacingAt(step, 5)
      expect(before, 'one lower level face').toHaveLength(1)
      expect(before[0].uuid).not.toBeNull()
      const after = downFacingAt(drilled, 5)
      // The floor folded into the lower level face: one face, half a disc
      // larger, and the render area is the exact GProp area on both sides.
      expect(after, 'the floor merged into the lower level').toHaveLength(1)
      expect(before[0].area).toBeDefined()
      expect(after[0].area!).toBeCloseTo(before[0].area! + Math.PI / 2, 6)
      expect(after[0].uuid, 'the lower level keeps its own uuid').toBe(before[0].uuid)
    })
  }

  // A hole at a point beside the circle an extrude already cut with the same
  // radius, drilled deeper: the new bore wall is coaxial with the existing one
  // and the clean folds them into one cylinder, which must keep the existing
  // bore's uuid. The circle is the extrude's profile; the hole drills the point.
  it('a bore merged into an existing coaxial bore of the same radius', () => {
    const bored: Spec = { features: [
      rectSketch('sk1', 10, 10),
      { id: 'ex1', kind: 'extrude', sketch: '$sk1', distance: 10, direction: 'normal', operation: 'new' },
      {
        id: 'skc', kind: 'sketch', label: 'Circle', plane: '@builtin_plane_front',
        entities: [{ id: 'c1', kind: 'circle' }], initial: { c1: [5, 5, 1] }, constraints: [],
      },
      {
        id: 'skp', kind: 'sketch', label: 'Bore point', plane: '@builtin_plane_front',
        entities: [{ id: 'p1', kind: 'point' }], initial: { p1: [5, 5] }, constraints: [],
      },
      { id: 'ex2', kind: 'extrude', sketch: '$skc', distance: 2, direction: 'normal', operation: 'cut' },
    ] }
    const drilled: Spec = { features: [
      ...bored.features,
      { id: 'hole1', kind: 'hole', hole: { sketch: 'entity:skp:p1', diameter: 2, depth: 6, target: 'body_ex1' } },
    ] }
    const before = mesh(bored)
    const bores = before.face_queries.flatMap((q, i) => (parseAncestry(q)[1] === 'cylinderface' ? [before.face_uuids[i]] : []))
    expect(bores, 'one existing bore').toHaveLength(1)
    expect(bores[0]).not.toBeNull()
    const after = mesh(drilled)
    const afterBores = after.face_queries.flatMap((q, i) => (parseAncestry(q)[1] === 'cylinderface' ? [after.face_uuids[i]] : []))
    // The bores merged: still one cylinder face, and it is the existing one.
    expect(afterBores, 'the bores merged into one face').toHaveLength(1)
    expect(afterBores[0]).toBe(bores[0])
  })
})

// The compose pass used to answer "which cleaned sub-shapes are IsSame to this
// query" with a `filter(IsSame)` over the whole cleaned pool: one embind
// crossing per (query, pool occurrence), which is quadratic in a large boolean
// (37.8 s of a 325-hole pattern solve). It now runs over an identity index that
// keeps every occurrence. The oracle below is the old filter form, kept here so
// the rewrite stays byte-identical in naming: the same handles, in the same
// order, duplicates and all.
describe.skipIf(!oc)('compose through clean matches the old IsSame filter (real OCC)', () => {
  let occ: OccModule
  if (oc) occ = oc

  function explorePool(scope: DisposeScope, shape: OccShape, kind: unknown): OccSubShape[] {
    const E = occ.TopAbs_ShapeEnum
    const exp = scope.track(new occ.TopExp_Explorer_2(shape, kind as never, E.TopAbs_SHAPE))
    const out: OccSubShape[] = []
    for (; exp.More(); exp.Next()) out.push(scope.track(exp.Current()) as OccSubShape)
    return out
  }

  function oracleComposeDiff(
    scope: DisposeScope,
    diff: BrepDiff,
    cleanHistory: OccHistory,
    cleaned: OccShape,
  ): BrepDiff {
    const E = occ.TopAbs_ShapeEnum
    const cleanedFaces = explorePool(scope, cleaned, E.TopAbs_FACE)
    const cleanedEdges = explorePool(scope, cleaned, E.TopAbs_EDGE)
    const mapOne = (s: OccSubShape, pool: OccSubShape[]): OccSubShape[] => {
      if (cleanHistory.IsRemoved(s)) return []
      const mods = drainList(scope, cleanHistory.Modified(s)) as OccSubShape[]
      if (mods.length === 0) {
        const passthrough = pool.filter((p) => p.IsSame(s))
        return passthrough.length ? passthrough : [s]
      }
      const out: OccSubShape[] = []
      for (const m of mods) {
        const matched = pool.filter((p) => p.IsSame(m))
        out.push(...(matched.length ? matched : [m]))
      }
      return out
    }
    const mapList = (items: unknown[], pool: OccSubShape[]): OccSubShape[] => {
      const result: OccSubShape[] = []
      const seen = new Set<OccSubShape>()
      for (const s of items as OccSubShape[]) {
        for (const m of mapOne(s, pool)) {
          if (!seen.has(m)) {
            seen.add(m)
            result.push(m)
          }
        }
      }
      return result
    }
    return {
      new_faces: mapList(diff.new_faces, cleanedFaces),
      inherited_faces: mapList(diff.inherited_faces, cleanedFaces),
      new_edges: mapList(diff.new_edges, cleanedEdges),
      inherited_edges: mapList(diff.inherited_edges, cleanedEdges),
      modified_input_faces: [...diff.modified_input_faces],
      deleted_input_faces: [...diff.deleted_input_faces],
      modified_input_edges: [...diff.modified_input_edges],
      deleted_input_edges: [...diff.deleted_input_edges],
    }
  }

  function oracleComposeOrigin(
    scope: DisposeScope,
    origin: FaceOrigin[],
    cleanHistory: OccHistory,
    cleaned: OccShape,
  ): FaceOrigin[] {
    const cleanedFaces = explorePool(scope, cleaned, occ.TopAbs_ShapeEnum.TopAbs_FACE)
    const candidates = new Map<OccSubShape, FaceOrigin[]>()
    const push = (output: OccSubShape, o: FaceOrigin): void => {
      const seen = candidates.get(output)
      if (seen === undefined) candidates.set(output, [o])
      else seen.push(o)
    }
    for (const o of origin) {
      if (cleanHistory.IsRemoved(o.output)) continue
      const mods = drainList(scope, cleanHistory.Modified(o.output)) as OccSubShape[]
      if (mods.length === 0) {
        const passthrough = cleanedFaces.filter((p) => p.IsSame(o.output))
        for (const p of passthrough.length ? passthrough : [o.output]) push(p, o)
      } else {
        for (const m of mods) {
          const matched = cleanedFaces.filter((p) => p.IsSame(m))
          for (const p of matched.length ? matched : [m]) push(p, o)
        }
      }
    }
    const out: FaceOrigin[] = []
    for (const [output, sources] of candidates) {
      const chosen = sources.find((s) => !s.fromTool) ?? sources[0]
      out.push({ output, source: chosen.source, fromTool: chosen.fromTool })
    }
    return out
  }

  function expectSameOccurrences(got: readonly OccSubShape[], want: readonly OccSubShape[], label: string): void {
    expect(got, `${label} length`).toHaveLength(want.length)
    for (let i = 0; i < want.length; i++) {
      expect(got[i].IsSame(want[i]), `${label}[${i}] is the same occurrence`).toBe(true)
    }
  }

  function expectSameCompose(
    raw: { shape: OccShape; diff: BrepDiff; faceOrigin: FaceOrigin[] },
    history: OccHistory,
    cleaned: OccShape,
    onComposed?: (diff: BrepDiff, cleaned: OccShape, scope: DisposeScope) => void,
  ): void {
    const scope = new DisposeScope()
    try {
      const wantDiff = oracleComposeDiff(scope, raw.diff, history, cleaned)
      const gotDiff = composeDiffThroughClean(occ, scope, raw.diff, history, cleaned)
      for (const key of ['new_faces', 'inherited_faces', 'new_edges', 'inherited_edges'] as const) {
        expectSameOccurrences(gotDiff[key] as OccSubShape[], wantDiff[key] as OccSubShape[], key)
      }
      // The input-side lists are carried as they are.
      for (const key of ['modified_input_faces', 'deleted_input_faces', 'modified_input_edges', 'deleted_input_edges'] as const) {
        expectSameOccurrences(gotDiff[key] as OccSubShape[], wantDiff[key] as OccSubShape[], key)
      }
      const wantOrigin = oracleComposeOrigin(scope, raw.faceOrigin, history, cleaned)
      const gotOrigin = composeOriginThroughClean(occ, scope, raw.faceOrigin, history, cleaned)
      expect(gotOrigin, 'faceOrigin length').toHaveLength(wantOrigin.length)
      for (let i = 0; i < wantOrigin.length; i++) {
        expect(gotOrigin[i].output.IsSame(wantOrigin[i].output), `faceOrigin[${i}] output`).toBe(true)
        expect(gotOrigin[i].source.IsSame(wantOrigin[i].source), `faceOrigin[${i}] source`).toBe(true)
        expect(gotOrigin[i].fromTool, `faceOrigin[${i}] side`).toBe(wantOrigin[i].fromTool)
      }
      // The returned handles live in this scope, so a case that reads them must
      // do it here, before it is disposed.
      onComposed?.(gotDiff, cleaned, scope)
    } finally {
      scope.dispose()
    }
  }

  // Raw boolean plus clean, the two inputs of the compose pass.
  function rawAndClean(
    scope: DisposeScope,
    target: OccShape,
    tools: OccShape[],
    op: 'cut' | 'fuse',
  ): { raw: { shape: OccShape; diff: BrepDiff; faceOrigin: FaceOrigin[] }; history: OccHistory; cleaned: OccShape } {
    const raw = booleanWithHistoryMany(occ, scope, target, tools, op)
    scope.track(raw.shape)
    const clean = cleanWithHistory(occ, scope, raw.shape)
    scope.track(clean.shape)
    return { raw, history: clean.history, cleaned: clean.shape }
  }

  it('a box fused with a box sharing a face', () => {
    const scope = new DisposeScope()
    try {
      const left = scope.track(makeBox(occ, scope, 10, 10, 10))
      const right = scope.track(makeBoxAt(occ, scope, [10, 0, 0], 10, 10, 10))
      const { raw, history, cleaned } = rawAndClean(scope, left, [right], 'fuse')
      expectSameCompose(raw, history, cleaned)
    } finally {
      scope.dispose()
    }
  })

  it('a plate cut by a 3 x 3 grid of hexes keeps every pool occurrence, duplicates included', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const plate = scope.track(makeBox(occ, scope, 100, 100, 1))
      const tools: OccShape[] = []
      for (let gy = 0; gy < 3; gy++) {
        for (let gx = 0; gx < 3; gx++) {
          const cx = 20 + gx * 30
          const cy = 20 + gy * 30
          // Vertex-on-x hexagon, circumradius 9, extruded through the plate.
          const loop: Vec3[] = Array.from({ length: 6 }, (_, i) => {
            const a = (Math.PI / 3) * i
            return [cx + 9 * Math.cos(a), cy + 9 * Math.sin(a), -0.5] as Vec3
          })
          tools.push(table.get<OccShape>(buildExtrudedProfile(occ, table, {
            loop, direction: [0, 0, 1], distance: 2,
          })))
        }
      }
      const { raw, history, cleaned } = rawAndClean(scope, plate, tools, 'cut')
      expectSameCompose(raw, history, cleaned, (diff, cleanedShape, composeScope) => {
        // The old comment's contract, pinned: a pool that lists an edge twice
        // (every edge shared by two faces) contributes both occurrences to the
        // composed diff rather than collapsing them by IsSame.
        const E = occ.TopAbs_ShapeEnum
        const pool = explorePool(composeScope, cleanedShape, E.TopAbs_EDGE)
        const doubled = pool.find((e, i) => pool.some((p, j) => j > i && p.IsSame(e)))
        expect(doubled, 'a cleaned edge the explorer lists twice').toBeDefined()
        const composed = [...diff.new_edges, ...diff.inherited_edges] as OccSubShape[]
        expect(composed.filter((e) => e.IsSame(doubled!))).toHaveLength(2)
      })
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  })

  it('a filleted box cut by a cylinder', () => {
    const scope = new DisposeScope()
    try {
      const box = scope.track(makeBox(occ, scope, 10, 10, 10))
      const mk = scope.track(new occ.BRepFilletAPI_MakeFillet(box, occ.ChFi3d_FilletShape.ChFi3d_Rational))
      const topEdge = canonicalEdges(occ, scope, box).find((e) => {
        const exp = scope.track(new occ.TopExp_Explorer_2(
          e as OccShape, occ.TopAbs_ShapeEnum.TopAbs_VERTEX, occ.TopAbs_ShapeEnum.TopAbs_SHAPE,
        ))
        const zs: number[] = []
        for (; exp.More(); exp.Next()) {
          const v = scope.track(occ.TopoDS.Vertex_1(scope.track(exp.Current())))
          zs.push(scope.track(occ.BRep_Tool.Pnt(v)).Z())
        }
        return zs.length === 2 && zs.every((z) => Math.abs(z - 10) < 1e-6)
      })
      expect(topEdge, 'a top edge to fillet').toBeDefined()
      mk.Add_2(2, topEdge as OccShape)
      mk.Build(noProgress(occ))
      const filleted = scope.track(mk.Shape())
      const bore = scope.track(makeCylinder(occ, scope, [5, 5, -1], [0, 0, 1], 2, 12))
      const { raw, history, cleaned } = rawAndClean(scope, filleted, [bore], 'cut')
      expectSameCompose(raw, history, cleaned)
    } finally {
      scope.dispose()
    }
  })
})
