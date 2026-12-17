// @vitest-environment node
//
// Real-OCC guard for the edge -> vertex index and the arc midpoint anchor:
// a box's faces walk four edges and each edge names two distinct corners, a
// cylinder's full-circle edges name one vertex twice, and a fillet arc offers
// its centre then its mid-sweep point, whose ids survive a radius change.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../occ/loadOcc'
import { SharedHarness } from '../occ/sharedHarness'
import { setSketchSolver, resetSketchSolver } from '../features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { anchorIdByDescriptor, toPartBundle, type Anchor, type PartBundle } from '../partBundle'
import type { MateAnchorDescriptor, PartResult } from '../../types/cad'

const oc = await loadOcc()
const solveBytes = loadSolver()

type Vec3 = [number, number, number]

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

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

describe.skipIf(!oc || !solveBytes)('edge vertices and arc midpoint anchors (real OCC + Rust solver)', () => {
  const harness = new SharedHarness(oc!)

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })

  function build(features: unknown[]): { bundle: PartBundle; raw: PartResult } {
    const result = harness.run({ version: 1, kind: 'part', features })
    const parts = result.bodies as Record<string, PartResult>
    const raw = Object.values(parts)[0]
    return { bundle: toPartBundle('doc-reveal', 'hash-reveal', parts), raw }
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

  // Entity-anchor slots of arcs: exactly the circle-then-point pair.
  function arcSlots(bundle: PartBundle): { index: number; ids: string[] }[] {
    const partMesh = bundle.bodies[0]
    const slots = partMesh.entityAnchors!.edges
    const out: { index: number; ids: string[] }[] = []
    slots.forEach((ids, index) => {
      if (ids.length !== 2) return
      if (bundle.anchors[ids[0]]?.kind !== 'circle' || bundle.anchors[ids[1]]?.kind !== 'point') return
      out.push({ index, ids: [...ids] })
    })
    return out
  }

  function vertexPoint(bundle: PartBundle, vertexIndex: number): Vec3 {
    const partMesh = bundle.bodies[0]
    const id = partMesh.entityAnchors!.vertices[vertexIndex][0]
    return bundle.anchors[id].point
  }

  it('a box: every face walks 4 edges and every edge names 2 distinct corners', () => {
    const { bundle, raw } = build(boxFeatures())
    const partMesh = bundle.bodies[0]
    expect(partMesh.faces).toHaveLength(6)
    for (const face of partMesh.faces!) expect(face.face_edges).toHaveLength(4)

    expect(partMesh.edgeVertices).toHaveLength(partMesh.edges.length)
    expect(partMesh.edgeVertices).toHaveLength(12)
    const vertexCount = raw.vertices!.length
    expect(vertexCount).toBe(8)
    for (const [first, last] of partMesh.edgeVertices!) {
      expect(first).not.toBe(last)
      expect(first).toBeGreaterThanOrEqual(0)
      expect(last).toBeGreaterThanOrEqual(0)
      expect(first).toBeLessThan(vertexCount)
      expect(last).toBeLessThan(vertexCount)
    }
  })

  it('a cylinder: every full-circle edge names its one vertex twice', () => {
    const { bundle, raw } = build([circleSketch('sk1', 5), extrude('ex1', 'sk1', 10)])
    const partMesh = bundle.bodies[0]
    expect(raw.vertices).toHaveLength(2)
    const fullCircles: number[] = []
    partMesh.edges.forEach((edge, index) => {
      if (edge.kind !== 'circle') return
      const span = Math.abs((edge.angle_end ?? 0) - (edge.angle_start ?? 0))
      if (Math.abs(span - 2 * Math.PI) < 1e-4) fullCircles.push(index)
    })
    expect(fullCircles.length).toBeGreaterThanOrEqual(2)
    for (const index of fullCircles) {
      const [first, last] = partMesh.edgeVertices![index]
      expect(first).toBe(last)
      expect(first).toBeGreaterThanOrEqual(0)
      expect(first).toBeLessThan(raw.vertices!.length)
    }
  })

  it('an arc edge offers its centre then its midpoint, on the arc and equidistant from its ends', () => {
    const { bundle } = build(filletFeatures(1))
    const arcs = arcSlots(bundle)
    expect(arcs.length).toBeGreaterThanOrEqual(1)
    const partMesh = bundle.bodies[0]
    for (const { index, ids } of arcs) {
      const [centreId, midpointId] = ids
      const centre: Anchor = bundle.anchors[centreId]
      const midpoint: Anchor = bundle.anchors[midpointId]
      expect(centre.kind).toBe('circle')
      expect(midpoint.kind).toBe('point')
      expect(midpoint.geom_hash).toBe(centre.geom_hash)
      const radius = partMesh.edges[index].radius!
      expect(dist(midpoint.point, centre.point)).toBeCloseTo(radius, 6)

      const ends = partMesh.edgeVertices![index]
      const a = vertexPoint(bundle, ends[0])
      const b = vertexPoint(bundle, ends[1])
      expect(dist(midpoint.point, a)).toBeCloseTo(dist(midpoint.point, b), 6)
      // The midpoint sits between its ends, not on either of them.
      expect(dist(midpoint.point, a)).toBeGreaterThan(0)
    }
  })

  it('rebuilding the fillet at another radius keeps both arc anchor ids and migrates by tier 1', () => {
    const first = build(filletFeatures(1)).bundle
    const second = build(filletFeatures(2)).bundle
    const firstArcs = arcSlots(first)
    const secondArcs = arcSlots(second)
    expect(firstArcs.length).toBeGreaterThanOrEqual(1)
    expect(secondArcs.length).toBe(firstArcs.length)

    const descriptorOf = (anchor: Anchor): MateAnchorDescriptor => ({
      geom_hash: anchor.geom_hash,
      kind: anchor.kind,
      created_by: anchor.created_by,
      point: anchor.point,
    })
    for (let i = 0; i < firstArcs.length; i++) {
      expect(secondArcs[i].ids).toEqual(firstArcs[i].ids)
      firstArcs[i].ids.forEach((id, j) => {
        const anchor = first.anchors[id]
        const migrated = anchorIdByDescriptor(second.anchors, descriptorOf(anchor))
        expect(migrated).toBe(secondArcs[i].ids[j])
      })
    }
  })
})
