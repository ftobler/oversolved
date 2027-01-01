// @vitest-environment node
//
// Real OCC + real bundle + real mate-solver response path: an open arc's
// midpoint anchor is revealed and resolved when its edge or a face beside it
// is hovered, and a seam-crossing arc lies on the visible short arc. The
// published angle range is pinned so a future OCC range convention change
// fails loudly instead of moving the midpoint onto the complement.

import { describe, it, expect, beforeAll } from 'vitest'
import 'fake-indexeddb/auto'
import { loadOcc } from '../occ/loadOcc'
import { SharedHarness } from '../occ/sharedHarness'
import { setSketchSolver, setSketchTopology, resetSketchSolver } from '../features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { loadPkgNodeExport, PKG_MATE } from '@/wasm-kernel/loadPkgNode'
import { toPartBundle, type PartBundle } from '../partBundle'
import { solveAssembly, type AssemblyBuildResponse } from '../solveAssembly'
import { freshDb, identityTransform, makeRelay, translationTransform } from '../solveAssemblyTestUtils'
import { assemblyEntityKey, resolveRevealCandidates } from '@/utils/anchorCandidates'
import { buildEntityMateRefs, buildEntityRevealRefs } from '@/utils/assemblyBodies'
import type { MateRef, PartResult } from '../../types/cad'

const oc = await loadOcc()
const solveBytes = loadSolver()
const solveMate = loadPkgNodeExport<(input: Uint8Array) => Uint8Array>('solve_mate_bytes', PKG_MATE)

type Vec3 = [number, number, number]

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function rectSketch(sketchId: string, w: number, h: number) {
  return {
    id: sketchId, kind: 'sketch' as const, label: 'Rectangle', plane: '@builtin_plane_front',
    entities: [
      { id: 'bottom', kind: 'line' as const }, { id: 'right', kind: 'line' as const },
      { id: 'top', kind: 'line' as const }, { id: 'left', kind: 'line' as const },
    ],
    initial: {
      bottom: [0, 0, w, 0], right: [w, 0, w, h],
      top: [w, h, 0, h], left: [0, h, 0, 0],
    },
    constraints: [
      { id: 'c1', kind: 'coincident' as const, a: { entity: 'bottom', point: 'end' as const }, b: { entity: 'right', point: 'start' as const } },
      { id: 'c2', kind: 'coincident' as const, a: { entity: 'right', point: 'end' as const }, b: { entity: 'top', point: 'start' as const } },
      { id: 'c3', kind: 'coincident' as const, a: { entity: 'top', point: 'end' as const }, b: { entity: 'left', point: 'start' as const } },
      { id: 'c4', kind: 'coincident' as const, a: { entity: 'left', point: 'end' as const }, b: { entity: 'bottom', point: 'start' as const } },
      { id: 'c5', kind: 'horizontal' as const, target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal' as const, target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical' as const, target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical' as const, target: { entity: 'left' } },
      { id: 'c9', kind: 'length' as const, target: { entity: 'bottom' }, value: w },
      { id: 'c10', kind: 'length' as const, target: { entity: 'left' }, value: h },
    ],
  }
}

function circleSketch(sketchId: string, r: number) {
  return {
    id: sketchId, kind: 'sketch' as const, label: 'Circle', plane: '@builtin_plane_front',
    entities: [{ id: 'c1', kind: 'circle' as const }],
    initial: { c1: [0, 0, r] },
  }
}

function extrude(id: string, sketchId: string, distance: number) {
  return {
    id, kind: 'extrude' as const, label: 'Extrude',
    sketch: `$${sketchId}`, distance, direction: 'normal', operation: 'new' as const,
  }
}

/** A closed D-shaped profile: the r10 arc from a0 to a1 degrees, closed by its chord. */
function arcSketch(a0: number, a1: number) {
  const at = (deg: number): [number, number] => [
    10 * Math.cos((deg * Math.PI) / 180),
    10 * Math.sin((deg * Math.PI) / 180),
  ]
  const p0 = at(a0)
  const p1 = at(a1)
  return {
    id: 'sk1', kind: 'sketch', label: 'Arc', plane: '@builtin_plane_front',
    entities: [{ id: 'arc', kind: 'arc' as const }, { id: 'chord', kind: 'line' as const }],
    initial: {
      arc: [0, 0, 10, a0, a1],
      chord: [p1[0], p1[1], p0[0], p0[1]],
    },
    constraints: [
      { id: 'f1', kind: 'fixed' as const, target: { entity: 'arc' } },
      { id: 'f2', kind: 'fixed' as const, target: { entity: 'chord' } },
    ],
  }
}

describe.skipIf(!oc || !solveBytes || !solveMate)('arc midpoint reveal (real OCC + mate solver)', () => {
  const harness = new SharedHarness(oc!)

  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
    setSketchTopology(loadTopology())
  })

  function build(features: unknown[]): { bundle: PartBundle; raw: PartResult } {
    const response = harness.run({ version: 1, kind: 'part', features })
    const failed = Object.values(response.result as Record<string, { status: string }>)
      .filter(feature => feature.status === 'exception')
    expect(failed).toEqual([])
    const parts = response.bodies as Record<string, PartResult>
    return { bundle: toPartBundle('doc-a', '1', parts), raw: Object.values(parts)[0] }
  }

  function boxFeatures(): unknown[] {
    return [rectSketch('sk1', 10, 10), extrude('ex1', 'sk1', 5)]
  }

  function filletFeatures(radius: number): unknown[] {
    const pre = harness.run({ version: 1, kind: 'part', features: boxFeatures() })
    const cornerEdge = (pre.bodies['body_ex1'] as PartResult).edge_queries![0]
    return [
      ...boxFeatures(),
      { id: 'fillet1', kind: 'fillet', edges: [cornerEdge], radius },
    ]
  }

  async function solveBundle(bundle: PartBundle): Promise<AssemblyBuildResponse> {
    freshDb()
    return solveAssembly([
      { handle: 'p1', doc_id: 'doc-a', transform: identityTransform(), fixed: true, bundle },
      { handle: 'p2', doc_id: 'doc-a', transform: translationTransform(40, 0, 0), bundle },
    ], { 'doc-a': '1' }, [], makeRelay().relay, solveMate!)
  }

  function hover(solved: AssemblyBuildResponse, kind: 'face' | 'edge', index: number): MateRef[] {
    return resolveRevealCandidates(
      [{ entityKey: assemblyEntityKey('p1', 0, kind, index) }],
      buildEntityMateRefs(solved.bodies, solved.anchorDescriptors),
      buildEntityRevealRefs(solved.bodies, solved.anchorDescriptors),
      solved.localAnchors,
    )
  }

  // Arc edges are the edge slots carrying a circle anchor then a point anchor.
  function arcEdgeIndices(bundle: PartBundle): number[] {
    const part = bundle.bodies[0]
    return part.entityAnchors!.edges.flatMap((ids, index) => {
      if (ids.length !== 2) return []
      const [centre, mid] = ids.map(id => bundle.anchors[id].kind)
      return centre === 'circle' && mid === 'point' ? [index] : []
    })
  }

  it('the fillet arc edge reveals centre, midpoint then ends, and both hover paths borrow their axis', async () => {
    const { bundle } = build(filletFeatures(1))
    const part = bundle.bodies[0]
    const arcs = arcEdgeIndices(bundle)
    expect(arcs.length).toBeGreaterThanOrEqual(1)
    const solved = await solveBundle(bundle)
    const reveal = buildEntityRevealRefs(solved.bodies, solved.anchorDescriptors)

    for (const edge of arcs) {
      const [centreId, midpointId] = part.entityAnchors!.edges[edge]
      const centre = bundle.anchors[centreId]
      const midpoint = bundle.anchors[midpointId]
      expect(centre.kind).toBe('circle')
      expect(midpoint.kind).toBe('point')
      expect(midpoint.geom_hash).toBe(centre.geom_hash)

      const ends = part.edgeVertices![edge]
      const endIds = ends.map(v => part.entityAnchors!.vertices[v][0])
      expect(endIds[0]).not.toBe(endIds[1])
      const endPoints = endIds.map(id => bundle.anchors[id].point as Vec3)

      // The edge's own reveal is its centre then midpoint, then both ends.
      const edgeReveal = reveal[assemblyEntityKey('p1', 0, 'edge', edge)]
      expect(edgeReveal.map(ref => ref.anchor)).toEqual([centreId, midpointId, ...endIds])

      // Hovering the arc edge resolves the midpoint with the arc centre's axis.
      const edgeRefs = hover(solved, 'edge', edge)
      const edgeMid = edgeRefs.find(ref => ref.anchor === midpointId)
      expect(edgeMid).toBeDefined()
      expect(edgeMid!.axis_anchor).toBe(centreId)
      expect(solved.localAnchors['p1'][midpointId].point).toEqual(midpoint.point)

      // Hovering a face in the arc's boundary walk carries the face's own axis.
      const face = part.faces!.findIndex((fact, fi) =>
        fact.face_edges?.includes(edge) && part.entityAnchors!.faces[fi].length > 0)
      expect(face).toBeGreaterThanOrEqual(0)
      const faceOwn = part.entityAnchors!.faces[face][0]
      const faceRefs = hover(solved, 'face', face)
      const faceMid = faceRefs.find(ref => ref.anchor === midpointId)
      expect(faceMid).toBeDefined()
      expect(faceMid!.axis_anchor).toBe(faceOwn)
      expect(faceRefs[0].anchor).toBe(faceOwn)

      for (const ref of [edgeMid!, faceMid!]) {
        const point = bundle.anchors[ref.anchor].point
        expect(point).toEqual(midpoint.point)
        expect(dist(point, centre.point)).toBeCloseTo(part.edges[edge].radius!, 6)
        expect(dist(point, endPoints[0])).toBeCloseTo(dist(point, endPoints[1]), 6)
        expect(dist(point, endPoints[0])).toBeGreaterThan(0)
      }
    }
  })

  it('an arc across the 2 pi seam keeps OCC ascending range and midpoints the short arc', async () => {
    // OCC's BRepAdaptor_Curve publishes an ascending contiguous range even
    // across the seam: the sketch arc 350..10 degrees arrives as 6.10865..
    // 6.45772 rad (350..370 degrees), so the raw mean is 360 degrees. A
    // descending range is not constructible here: buildArcEdge normalises
    // every profile arc to an ascending range, GC_MakeArcOfCircle normalises
    // an end below the start in the same way, and reversing an edge changes
    // its orientation flag rather than its parameter order.
    const { bundle } = build([
      arcSketch(350, 10),
      extrude('ex1', 'sk1', 5),
    ])
    const part = bundle.bodies[0]
    const arcs = arcEdgeIndices(bundle)
    expect(arcs).toHaveLength(2)

    const solved = await solveBundle(bundle)
    for (const edge of arcs) {
      const curve = part.edges[edge]
      expect(curve.kind).toBe('circle')
      // Pin the actual radian range this OCC build publishes.
      expect(curve.angle_start).toBeCloseTo((350 * Math.PI) / 180, 9)
      expect(curve.angle_end).toBeCloseTo((370 * Math.PI) / 180, 9)
      expect(curve.angle_end! - curve.angle_start!).toBeCloseTo((20 * Math.PI) / 180, 9)

      const [centreId, midpointId] = part.entityAnchors!.edges[edge]
      const centre = bundle.anchors[centreId].point
      const midpoint = bundle.anchors[midpointId].point
      // The short arc's midpoint is at 0 degrees, not the 180 degree complement.
      expect(midpoint[0]).toBeCloseTo(centre[0] + 10, 6)
      expect(midpoint[1]).toBeCloseTo(centre[1], 9)
      expect(midpoint[2]).toBeCloseTo(centre[2], 9)
      expect(dist(midpoint, centre)).toBeCloseTo(10, 6)

      const ends = part.edgeVertices![edge]
        .map(v => bundle.anchors[part.entityAnchors!.vertices[v][0]].point as Vec3)
      expect(dist(midpoint, ends[0])).toBeCloseTo(dist(midpoint, ends[1]), 6)

      const refs = hover(solved, 'edge', edge)
      const midRef = refs.find(ref => ref.anchor === midpointId)
      expect(midRef).toBeDefined()
      expect(midRef!.axis_anchor).toBe(centreId)
      expect(solved.localAnchors['p1'][midpointId].point).toEqual(midpoint)
    }
  })

  it('a cylinder full-circle edge keeps only its centre anchor', async () => {
    const { bundle } = build([circleSketch('sk1', 5), extrude('ex1', 'sk1', 10)])
    const part = bundle.bodies[0]
    const fullCircles = part.edges.flatMap((edge, index) => {
      if (edge.kind !== 'circle') return []
      const span = Math.abs((edge.angle_end ?? 0) - (edge.angle_start ?? 0))
      return Math.abs(span - 2 * Math.PI) < 1e-4 ? [index] : []
    })
    expect(fullCircles.length).toBeGreaterThanOrEqual(2)
    for (const edge of fullCircles) {
      const ids = part.entityAnchors!.edges[edge]
      expect(ids).toHaveLength(1)
      expect(bundle.anchors[ids[0]].kind).toBe('circle')
    }
  })
})
