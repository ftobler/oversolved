// @vitest-environment node
//
// Real OCC + real mate solver: a fillet run along a 15 degree side ends on two
// ellipses, whose centres are the fillet axis' own ends. Hovering either face
// beside such an edge must offer them, and a fixed mate must solve on them.

import { describe, it, expect, beforeAll } from 'vitest'
import 'fake-indexeddb/auto'
import { loadOcc } from '../occ/loadOcc'
import { SharedHarness } from '../occ/sharedHarness'
import { setSketchSolver, setSketchTopology, resetSketchSolver } from '../features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { loadPkgNodeExport, PKG_MATE } from '@/wasm-kernel/loadPkgNode'
import { partFrameAnchorId, toPartBundle, type PartBundle } from '../partBundle'
import { solveAssembly, type AssemblyBuildResponse } from '../solveAssembly'
import { freshDb, identityTransform, makeRelay, translationTransform } from '../solveAssemblyTestUtils'
import { assemblyEntityKey, resolveRevealCandidates } from '@/utils/anchorCandidates'
import { buildEntityMateRefs, buildEntityRevealRefs } from '@/utils/assemblyBodies'
import type { MateRef, PartResult } from '../../types/cad'

const oc = await loadOcc()
const solveBytes = loadSolver()
const solveMate = loadPkgNodeExport<(input: Uint8Array) => Uint8Array>('solve_mate_bytes', PKG_MATE)

type Vec3 = [number, number, number]

const RADIUS = 5
// Sketch v of the slanted side's far end; Top maps sketch v onto world -Z.
const FAR = 15 - 30 * Math.tan(Math.PI / 12)

// The fillet axis meets the end faces x = -15 and x = 15 here.
const CAPS: readonly Vec3[] = [[-15, 5, -9.8236], [15, 5, -1.7851]]

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function blockFeatures(): unknown[] {
  const joint = (id: string, a: string, b: string) => ({
    id, kind: 'coincident', a: { entity: a, point: 'end' }, b: { entity: b, point: 'start' },
  })
  return [
    // The 30 x 30 square less the corner its 15 degree line cuts off.
    {
      id: 'sk1', kind: 'sketch', label: 'Profile', plane: '@builtin_plane_top',
      entities: ['near', 'right', 'slant', 'left'].map(id => ({ id, kind: 'line' })),
      initial: {
        near: [-15, -15, 15, -15], right: [15, -15, 15, FAR],
        slant: [15, FAR, -15, 15], left: [-15, 15, -15, -15],
      },
      constraints: [
        joint('c1', 'near', 'right'), joint('c2', 'right', 'slant'),
        joint('c3', 'slant', 'left'), joint('c4', 'left', 'near'),
      ],
    },
    {
      id: 'ex1', kind: 'extrude', label: 'Extrude', sketch: '$sk1',
      distance: 10, direction: 'normal', operation: 'new',
    },
  ]
}

describe.skipIf(!oc || !solveBytes || !solveMate)('ellipse edge anchors (real OCC + mate solver)', () => {
  let bundle: PartBundle
  let ellipses: number[]

  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
    // The global setup installs this per test, too late for a build made here.
    setSketchTopology(loadTopology())
    const harness = new SharedHarness(oc!)
    const run = (features: unknown[]) => {
      const response = harness.run({ version: 1, kind: 'part', features })
      const failed = Object.values(response.result as Record<string, { status: string }>)
        .filter(feature => feature.status === 'exception')
      expect(failed).toEqual([])
      return response.bodies as Record<string, PartResult>
    }
    const raw = Object.values(run(blockFeatures()))[0]
    const slantedTop = raw.edges!.findIndex(ed => ed.kind === 'line'
      && Math.abs(ed.start[1] - 10) < 1e-6 && Math.abs(ed.end[1] - 10) < 1e-6
      && Math.abs(ed.end[0] - ed.start[0]) > 1 && Math.abs(ed.end[2] - ed.start[2]) > 1)
    expect(slantedTop).toBeGreaterThanOrEqual(0)
    bundle = toPartBundle('doc-a', '1', run([
      ...blockFeatures(),
      { id: 'fillet1', kind: 'fillet', edges: [raw.edge_queries![slantedTop]], radius: RADIUS },
    ]))
    ellipses = bundle.bodies[0].edges.flatMap((ed, i) => (ed.kind === 'ellipse' ? [i] : []))
  })

  async function solve(refA?: MateRef): Promise<AssemblyBuildResponse> {
    freshDb()
    const mates = refA === undefined ? [] : [{
      id: 'm1', kind: 'fixed' as const, ref_a: refA,
      ref_b: { part: 'p2', anchor: partFrameAnchorId('Origin')! },
    }]
    return solveAssembly([
      { handle: 'p1', doc_id: 'doc-a', transform: identityTransform(), fixed: true, bundle },
      { handle: 'p2', doc_id: 'doc-a', transform: translationTransform(40, 0, 0), bundle },
    ], { 'doc-a': '1' }, mates, makeRelay().relay, solveMate!)
  }

  // The refs hovering one entity of p1 draws, exactly as the viewport resolves them.
  function hover(solved: AssemblyBuildResponse, kind: 'face' | 'edge', index: number): MateRef[] {
    return resolveRevealCandidates(
      [{ entityKey: assemblyEntityKey('p1', 0, kind, index) }],
      buildEntityMateRefs(solved.bodies, solved.anchorDescriptors),
      buildEntityRevealRefs(solved.bodies, solved.anchorDescriptors),
      solved.localAnchors,
    )
  }

  const pointOf = (ref: MateRef): Vec3 => bundle.anchors[ref.anchor].point
  const refAt = (refs: MateRef[], p: Vec3) => refs.find(ref => dist(pointOf(ref), p) < 1e-3)

  function faceOfAnchorKind(kind: string): number {
    const index = bundle.bodies[0].entityAnchors!.faces.findIndex(ids => bundle.anchors[ids[0]]?.kind === kind)
    expect(index).toBeGreaterThanOrEqual(0)
    return index
  }

  // The flat end face that carries one ellipse edge.
  function endFaceOf(edge: number): number {
    const { faces, entityAnchors } = bundle.bodies[0]
    const index = faces!.findIndex((face, i) =>
      face.face_edges?.includes(edge) && bundle.anchors[entityAnchors!.faces[i][0]]?.kind === 'plane')
    expect(index).toBeGreaterThanOrEqual(0)
    return index
  }

  it('each ellipse edge gives its centre on the fillet axis, then its midpoint on the curve', () => {
    expect(ellipses).toHaveLength(2)
    const centres: Vec3[] = []
    for (const edge of ellipses) {
      const [centre, mid] = bundle.bodies[0].entityAnchors!.edges[edge].map(id => bundle.anchors[id])
      expect([centre.kind, mid.kind]).toEqual(['ellipse', 'point'])
      expect(Math.abs(centre.axis[0])).toBeCloseTo(1, 9)
      expect(mid.point[0]).toBeCloseTo(centre.point[0], 9)
      const ends = bundle.bodies[0].edgeVertices![edge]
        .map(v => bundle.anchors[bundle.bodies[0].entityAnchors!.vertices[v][0]].point)
      // Between its ends, and a fillet radius away from the axis direction.
      for (const end of ends) expect(dist(mid.point, end)).toBeLessThan(dist(ends[0], ends[1]))
      const axis: Vec3 = [Math.cos(Math.PI / 12), 0, Math.sin(Math.PI / 12)]
      const d: Vec3 = [0, 1, 2].map(k => mid.point[k] - centre.point[k]) as Vec3
      const along = d[0] * axis[0] + d[1] * axis[1] + d[2] * axis[2]
      expect(Math.sqrt(dist(d, [0, 0, 0]) ** 2 - along ** 2)).toBeCloseTo(RADIUS, 6)
      centres.push(centre.point)
    }
    centres.sort((a, b) => a[0] - b[0])
    centres.forEach((centre, i) => expect(dist(centre, CAPS[i])).toBeLessThan(1e-3))
  })

  it('the rounded face reveals its axis midpoint and both caps, a flat end its centre and midpoint', async () => {
    const solved = await solve()
    const cylinder = faceOfAnchorKind('cylinder')
    const rounded = hover(solved, 'face', cylinder)
    for (const p of CAPS) expect(refAt(rounded, p), `ball at ${p}`).toBeDefined()
    // The face's own ball is the middle of its axial span. The slanted ends skew
    // that span, so it sits between the caps on their line, not halfway.
    const own = rounded.find(ref => ref.anchor === bundle.bodies[0].entityAnchors!.faces[cylinder][0])
    expect(own).toBeDefined()
    const toCaps = CAPS.map(p => dist(pointOf(own!), p))
    expect(toCaps[0] + toCaps[1]).toBeCloseTo(dist(CAPS[0], CAPS[1]), 3)
    for (const d of toCaps) expect(d).toBeGreaterThan(RADIUS)

    for (const edge of ellipses) {
      const flat = hover(solved, 'face', endFaceOf(edge)).map(ref => ref.anchor)
      const own = bundle.bodies[0].entityAnchors!.edges[edge]
      expect(own).toHaveLength(2)
      expect(flat).toEqual(expect.arrayContaining(own))
    }
  })

  it('a fixed mate on a cap solves, picked from either face and from the edge itself', async () => {
    const free = await solve()
    const edge = ellipses.find(i => dist(bundle.bodies[0].edges[i].point as Vec3, CAPS[1]) < 1e-3)!
    const cylinder = faceOfAnchorKind('cylinder')
    const endFace = endFaceOf(edge)
    const anchorOfFace = (face: number) => bundle.bodies[0].entityAnchors!.faces[face][0]
    const picks: [string, MateRef[], string | undefined][] = [
      ['rounded face', hover(free, 'face', cylinder), anchorOfFace(cylinder)],
      ['flat end', hover(free, 'face', endFace), anchorOfFace(endFace)],
      ['edge', hover(free, 'edge', edge), undefined],
    ]
    for (const [label, refs, axisAnchor] of picks) {
      const ref = refAt(refs, CAPS[1])
      expect(ref, label).toBeDefined()
      // A face lends the cap its own axis; the edge keeps the ellipse's normal.
      expect(ref!.axis_anchor, label).toBe(axisAnchor)

      const solved = await solve(ref)
      const status = solved.status.mates['m1']
      expect(status.error, label).toBeUndefined()
      expect(status.stale, label).toBe(false)
      expect(status.residual!, label).toBeLessThan(1e-4)
      const p2 = solved.transforms['p2']
      expect(dist([p2.tx, p2.ty, p2.tz], CAPS[1]), label).toBeLessThan(1e-3)

      // The mate's axis is the one the pick showed: p2's origin axis (+Z) lies on it.
      const axis = bundle.anchors[axisAnchor ?? ref!.anchor].axis
      const z: Vec3 = [
        2 * (p2.qx * p2.qz + p2.qw * p2.qy),
        2 * (p2.qy * p2.qz - p2.qw * p2.qx),
        1 - 2 * (p2.qx ** 2 + p2.qy ** 2),
      ]
      expect(Math.abs(z[0] * axis[0] + z[1] * axis[1] + z[2] * axis[2]), label).toBeCloseTo(1, 6)
    }
  })
})
