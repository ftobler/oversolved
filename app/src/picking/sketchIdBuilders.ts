import * as THREE from 'three'
import type { Sketch, LineSegment, Circle, Arc, Ellipse, Spline, FitSpline } from '@/types/cad'
import { getEntityKind } from '@/types/cad'
import { sampleArcCCW, sampleEllipse, sampleBezier } from '@/utils/geometry/sketchHelpers'
import { fitSplinePolyline } from '@/utils/geometry/fitSpline'
import { sketchVertexEntries } from '@/utils/geometry/sketchPointGroups'

// Pure builders that turn a sketch + plane matrix into the segment/vertex
// buffers the sketchEntity / sketchVertex ID layers consume. Lives outside the
// hook so it can be unit-tested without React and reused by callers that do not
// want the registration side effects.

function appendSegment(
  out: number[],
  m: THREE.Matrix4,
  v: THREE.Vector3,
  ax: number, ay: number,
  bx: number, by: number,
): void {
  v.set(ax, ay, 0).applyMatrix4(m)
  out.push(v.x, v.y, v.z)
  v.set(bx, by, 0).applyMatrix4(m)
  out.push(v.x, v.y, v.z)
}

export interface Segments {
  segmentPositions: Float32Array
  segmentToEdge: Uint32Array
  edgeQueries: string[]
}

export interface Vertices {
  vertices: [number, number, number][]
  vertexQueries: string[]
}

export function buildSketchSegments(
  featureId: string,
  sketch: Sketch,
  planeMatrix: THREE.Matrix4,
): Segments {
  const positions: number[] = []
  const segmentToEdge: number[] = []
  const edgeQueries: string[] = []
  const v = new THREE.Vector3()

  for (const [entityId, entity] of Object.entries(sketch)) {
    const kind = getEntityKind(entity)
    const before = positions.length
    if (kind === 'line') {
      const l = entity as LineSegment
      appendSegment(positions, planeMatrix, v, l.start[0], l.start[1], l.end[0], l.end[1])
    } else if (kind === 'arc') {
      const a = entity as Arc
      const pts = sampleArcCCW(a.center[0], a.center[1], a.radius, a.angle_start, a.angle_end)
      for (let i = 0; i < pts.length - 1; i++) {
        appendSegment(positions, planeMatrix, v, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1])
      }
    } else if (kind === 'circle') {
      const c = entity as Circle
      const pts = sampleArcCCW(c.center[0], c.center[1], c.radius, 0, 360)
      for (let i = 0; i < pts.length - 1; i++) {
        appendSegment(positions, planeMatrix, v, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1])
      }
    } else if (kind === 'ellipse') {
      const el = entity as Ellipse
      const pts = sampleEllipse(el.center[0], el.center[1], el.a, el.b, el.theta)
      for (let i = 0; i < pts.length - 1; i++) {
        appendSegment(positions, planeMatrix, v, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1])
      }
    } else if (kind === 'spline') {
      const sp = entity as Spline
      const pts = sampleBezier(sp.p1, sp.p2, sp.p3, sp.p4)
      for (let i = 0; i < pts.length - 1; i++) {
        appendSegment(positions, planeMatrix, v, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1])
      }
    } else if (kind === 'fit_spline') {
      const fs = entity as FitSpline
      const pts = fitSplinePolyline(fs.points, fs.handleStart, fs.handleEnd)
      for (let i = 0; i < pts.length - 1; i++) {
        appendSegment(positions, planeMatrix, v, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1])
      }
    } else {
      // point entities have no segments; they show only via the vertex layer.
      continue
    }
    const newSegments = (positions.length - before) / 6
    if (newSegments === 0) continue
    const edgeIdx = edgeQueries.length
    edgeQueries.push(`entity:${featureId}:${entityId}`)
    for (let i = 0; i < newSegments; i++) segmentToEdge.push(edgeIdx)
  }

  return {
    segmentPositions: new Float32Array(positions),
    segmentToEdge: new Uint32Array(segmentToEdge),
    edgeQueries,
  }
}

/** Every finite sketch vertex is registered, including every member of every
 *  coordinate point group. Co-located members are recovered by the registry's
 *  mark index, so `resolveAllSync` returns the whole group and the anchor (the
 *  first registered entry) leads. */
export function buildSketchVertices(
  featureId: string,
  sketch: Sketch,
  planeMatrix: THREE.Matrix4,
): Vertices {
  const vertices: [number, number, number][] = []
  const vertexQueries: string[] = []
  const v = new THREE.Vector3()
  for (const entry of sketchVertexEntries(featureId, sketch)) {
    v.set(entry.x, entry.y, 0).applyMatrix4(planeMatrix)
    vertices.push([v.x, v.y, v.z])
    vertexQueries.push(entry.id)
  }
  return { vertices, vertexQueries }
}
