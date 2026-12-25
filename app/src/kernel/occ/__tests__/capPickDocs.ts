// Documents and build readers for the cap pick tests: small extrudes from bare
// shapes, and lookups that find a face or a rim edge by where it lies. The tests
// may look geometry up; the kernel under test may not.
import type { BuildResponse } from '../../builder'
import { repoFromSnapshot } from '../../builderSnapshot'
import type { Repository } from '../../query'

export type Feature = Record<string, unknown>
export type Shapes = Record<string, number[]>
export type Vec = number[]

export const HEIGHT = 10

// ─── documents ───

/** A sketch from bare shapes: four numbers are a line, three a circle. */
export function sketch(id: string, shapes: Shapes, plane = '@builtin_plane_front'): Feature {
  return {
    id, kind: 'sketch', plane, constraints: [],
    entities: Object.entries(shapes).map(([eid, v]) => ({ id: eid, kind: v.length === 3 ? 'circle' : 'line' })),
    initial: shapes,
  }
}

/** A rectangle whose four lines carry one prefix. */
export function rect(prefix: string, x0: number, y0: number, w: number, h: number): Shapes {
  return {
    [`${prefix}b`]: [x0, y0, x0 + w, y0],
    [`${prefix}r`]: [x0 + w, y0, x0 + w, y0 + h],
    [`${prefix}t`]: [x0 + w, y0 + h, x0, y0 + h],
    [`${prefix}l`]: [x0, y0 + h, x0, y0],
  }
}

export function extrude(id: string, sketchId: string, fields: Feature = {}): Feature {
  return { id, kind: 'extrude', extrude: { sketch: `@${sketchId}`, distance: HEIGHT, operation: 'new', ...fields } }
}

export const probe = (id: string, plane: string): Feature => sketch(id, { mark: [0, 0, 1] }, plane)
export const fillet = (id: string, edge: string): Feature => ({ id, kind: 'fillet', fillet: { edges: [edge], radius: 1 } })
export const shell = (id: string, face: string): Feature => ({ id, kind: 'shell', shell: { faces: [face], thickness: 1 } })

export const PLATE = rect('p', 0, 0, 40, 30)
export const withoutKeys = (shapes: Shapes, ...keys: string[]): Shapes =>
  Object.fromEntries(Object.entries(shapes).filter(([k]) => !keys.includes(k)))

// ─── reading a build ───

export interface FaceRow { uuid: string | null; query: string; centroid: Vec; normal: Vec; type: string; part: string }

export function faces(result: BuildResponse): FaceRow[] {
  const out: FaceRow[] = []
  for (const [id, part] of Object.entries(result.bodies as Record<string, Record<string, unknown>>)) {
    const mesh = part.mesh as {
      face_data: { centroid: Vec; normal: Vec; surface_type: string }[]
      face_queries: string[]
      face_uuids: (string | null)[]
    } | undefined
    mesh?.face_data.forEach((fd, i) => out.push({
      uuid: mesh.face_uuids[i], query: mesh.face_queries[i],
      centroid: fd.centroid, normal: fd.normal, type: fd.surface_type, part: id,
    }))
  }
  return out
}

export function onlyFace(result: BuildResponse, match: (f: FaceRow) => boolean): FaceRow {
  const hits = faces(result).filter(match)
  if (hits.length !== 1) throw new Error(`expected one face, matched ${hits.length}`)
  return hits[0]
}

/** The flat face at height `z` looking up or down the extrude direction. */
export const capFace = (result: BuildResponse, z: number, near?: number): FaceRow =>
  onlyFace(result, (f) =>
    f.type === 'flatface' && Math.abs(f.normal[2]) > 0.999 && Math.abs(f.centroid[2] - z) < 1e-6
    && (near === undefined || Math.abs(f.centroid[0] - near) < 1))

/** The one straight edge at height `z` whose ends both lie on `y`. */
export function rimEdge(result: BuildResponse, z: number, y: number): string {
  const hits: string[] = []
  for (const part of Object.values(result.bodies as Record<string, Record<string, unknown>>)) {
    const edges = part.edges as { start?: Vec; end?: Vec; kind: string }[]
    const queries = part.edge_queries as string[]
    edges.forEach((e, i) => {
      if (e.kind !== 'line' || !e.start || !e.end) return
      if ([e.start, e.end].every((p) => Math.abs(p[2] - z) < 1e-6 && Math.abs(p[1] - y) < 1e-6)) hits.push(queries[i])
    })
  }
  if (hits.length !== 1) throw new Error(`expected one rim edge, matched ${hits.length}`)
  return hits[0]
}

export function repoAfter(result: BuildResponse, featureId: string): Repository {
  return repoFromSnapshot(result._build_state!.checkpoints[featureId].repo_snapshot as Record<string, unknown>)
}
