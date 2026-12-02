// A body whose creator is missing publishes empty query placeholders. Those
// rows have no identity, so the projection must refuse them by name rather than
// draw them anonymously or drop them silently (R4).

import { describe, expect, it } from 'vitest'
import { assertSourceRowsNamed, type BodySourcePayload } from '../sourceTables'
import type { EdgeData } from '../../../types/cad'

const line: EdgeData = { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] }

function payload(overrides: Partial<BodySourcePayload> = {}): BodySourcePayload {
  return {
    id: 'body_x',
    edges: [line],
    edge_queries: ['?named'],
    hidden_edges: [],
    vertices: [[0, 0, 0]],
    vertex_queries: ['?vnamed'],
    hidden_vertices: [],
    mesh: { face_queries: ['?fnamed'] },
    ...overrides,
  }
}

describe('projection source rows must be named', () => {
  it('accepts a fully named body', () => {
    expect(() => assertSourceRowsNamed('body_x', payload())).not.toThrow()
  })

  it('refuses an unnamed visible edge by name', () => {
    expect(() => assertSourceRowsNamed('body_x', payload({ edge_queries: [''] })))
      .toThrow(/body_x edge 0 has no minted query/)
  })

  it('refuses an unnamed visible vertex by name', () => {
    expect(() => assertSourceRowsNamed('body_x', payload({ vertex_queries: [''] })))
      .toThrow(/body_x vertex 0 has no minted query/)
  })

  it('refuses an unnamed face by name', () => {
    expect(() => assertSourceRowsNamed('body_x', payload({ mesh: { face_queries: [''] } })))
      .toThrow(/body_x face 0 has no minted query/)
  })

  it('allows a hidden edge to stay unnamed, because it is never published', () => {
    expect(() => assertSourceRowsNamed('body_x', payload({ edge_queries: [''], hidden_edges: [0] })))
      .not.toThrow()
  })

  it('allows a hidden vertex to stay unnamed, because it is never published', () => {
    expect(() => assertSourceRowsNamed('body_x', payload({ vertex_queries: [''], hidden_vertices: [0] })))
      .not.toThrow()
  })
})
