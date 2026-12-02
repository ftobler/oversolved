// The part documents the sheet transaction tests build: a flat plate and an L,
// both real sketches and extrudes, plus the face query a Convert needs. A
// topo-fallback `@body/face/N` is not a query the resolver reads, so the test
// asks the first build for the construction UUID of the fixture's own fixed
// face and hands that back as an ancestry query.

import { SharedHarness } from '../../occ/sharedHarness'
import { DisposeScope } from '../../occ/disposeScope'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { PartSolid } from '../../types3d'
import { fixedFaceOf } from './profiles'
import { stripPartDoc } from './partDocs'
import { makeAncestryQuery } from '../../query'

export type Dict = Record<string, unknown>

export function rectSketch(id: string, w: number, h: number): Dict {
  return {
    id, kind: 'sketch', label: 'Rectangle', plane: '@builtin_plane_front',
    entities: [
      { id: 'bottom', kind: 'line' }, { id: 'right', kind: 'line' },
      { id: 'top', kind: 'line' }, { id: 'left', kind: 'line' },
    ],
    initial: {
      bottom: [0, 0, w, 0], right: [w, 0, w, h],
      top: [w, h, 0, h], left: [0, h, 0, 0],
    },
    constraints: [
      { id: 'c1', kind: 'coincident', a: { entity: 'bottom', point: 'end' }, b: { entity: 'right', point: 'start' } },
      { id: 'c2', kind: 'coincident', a: { entity: 'right', point: 'end' }, b: { entity: 'top', point: 'start' } },
      { id: 'c3', kind: 'coincident', a: { entity: 'top', point: 'end' }, b: { entity: 'left', point: 'start' } },
      { id: 'c4', kind: 'coincident', a: { entity: 'left', point: 'end' }, b: { entity: 'bottom', point: 'start' } },
      { id: 'c5', kind: 'horizontal', target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal', target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical', target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical', target: { entity: 'left' } },
      { id: 'c9', kind: 'length', target: { entity: 'bottom' }, value: w },
      { id: 'c10', kind: 'length', target: { entity: 'left' }, value: h },
    ],
  }
}

/** A 60 x 40 plate, 2 mm thick: one panel, easy hole and cut site. */
export const PLATE_DOC = (): Dict => ({
  features: [
    rectSketch('sk1', 60, 40),
    { id: 'ex1', kind: 'extrude', label: 'Plate', sketch: '$sk1', distance: 2, operation: 'new' },
  ],
})

/** The phase-1 L: two panels and one 90 degree bend. */
export const L_DOC = (): Dict => stripPartDoc(
  [[0, 0], [49, 0], [49, 29]], [0, 3, 0], 2, 40,
) as Dict

export function lastStore(response: { _build_state: { feature_order: string[]; checkpoints: Record<string, { body_store_snapshot: Record<string, PartSolid> }> } }): Record<string, PartSolid> {
  const order = response._build_state.feature_order
  const last = order[order.length - 1]
  return last === undefined ? {} : response._build_state.checkpoints[last]?.body_store_snapshot ?? {}
}

/** A face query naming the fixture's fixed plane, built from that face's
 *  construction UUID so it resolves on the build under test. The build that
 *  mints the query runs on its own throwaway harness, so the caller's table
 *  holds exactly the builds it means to compare. */
export function fixedFaceQuery(
  oc: OccModule,
  doc: Dict,
  partId = 'body_ex1',
): string {
  const h = new SharedHarness(oc)
  const response = h.run(doc)
  const part = lastStore(response)[partId]
  const shape = h.table.get<OccShape>(part.shape!)
  const scope = new DisposeScope()
  const index = fixedFaceOf(oc, scope, shape, 'plane')
  scope.dispose()
  h.table.disposeAll()
  const uuid = part.face_uuids?.[index] ?? null
  if (uuid === null) throw new Error('the fixture fixed face has no UUID')
  return makeAncestryQuery([`@u|${uuid}`], 'flatface')
}

/** The query of the body's largest flat face, from a throwaway build's render
 *  mesh: the plate picks its skin this way (the L's largest flat face is an end
 *  cap, a side face, so the L uses `fixedFaceQuery`). */
export function flatFaceQuery(
  oc: OccModule,
  doc: Dict,
  partId = 'body_ex1',
  files?: ReadonlyMap<string, Uint8Array>,
): string {
  const h = new SharedHarness(oc)
  const response = h.run(doc, files === undefined ? undefined : { files })
  const mesh = (response.bodies[partId] as {
    mesh?: { face_data?: { surface_type?: string; area?: number }[]; face_queries?: string[] }
  }).mesh
  const data = mesh?.face_data ?? []
  const queries = mesh?.face_queries ?? []
  let best = -1
  let bestArea = -1
  data.forEach((face, i) => {
    if (face.surface_type !== 'flatface') return
    const area = face.area ?? 0
    if (area > bestArea) {
      bestArea = area
      best = i
    }
  })
  h.table.disposeAll()
  if (best < 0 || queries[best] === undefined) throw new Error('the fixture body has no flat face')
  return queries[best]
}

export interface EdgeChoice {
  query: string
  length: number
}

/** The body's shortest and longest straight edges, from the render mesh: the
 *  shortest is a thickness edge, the longest a skin outline edge. */
export function edgeChoices(response: { bodies: Record<string, unknown> }, partId = 'body_ex1'): EdgeChoice[] {
  const part = response.bodies[partId] as {
    edges?: ({ kind?: string; start?: number[]; end?: number[] } | object)[]
    edge_queries?: string[]
  }
  const out: EdgeChoice[] = []
  ;(part.edges ?? []).forEach((edge, i) => {
    const e = edge as { kind?: string; start?: number[]; end?: number[] }
    const query = part.edge_queries?.[i]
    if (query === undefined || e.kind !== 'line' || e.start === undefined || e.end === undefined) return
    const length = Math.hypot(e.end[0] - e.start[0], e.end[1] - e.start[1], e.end[2] - e.start[2])
    out.push({ query, length })
  })
  return out.sort((a, b) => a.length - b.length)
}
