import { describe, it, expect } from 'vitest'
import { buildBaselineBody } from '../baselineBody'

describe('buildBaselineBody construction names', () => {
  it('sorts names, drops nulls and preserves duplicates', () => {
    const body = buildBaselineBody('body_1', {
      created_by: 'ex1',
      modified_by: ['f2', 'f1'],
      mesh: {
        vertices: [[0, 0, 0]],
        faces: [[0, 0, 0]],
        face_data: [
          { centroid: [0, 0, 0], normal: [0, 0, 1] },
          { centroid: [1, 0, 0], normal: [0, 0, 1] },
        ],
        face_uuids: ['u_b', null, 'u_a', 'u_a'],
      },
      edges: [{ kind: 'line' }, { kind: 'line' }, { kind: 'line' }],
      edge_uuids: ['e_b', null, 'e_a'],
    })
    expect(body.face_names).toEqual(['u_a', 'u_a', 'u_b'])
    expect(body.edge_names).toEqual(['e_a', 'e_b'])
    expect(body.face_count).toBe(2)
    expect(body.edge_count).toBe(3)
    expect(body).not.toHaveProperty('face_hashes')
    expect(body).not.toHaveProperty('edge_hashes')
  })

  it('turns missing or non-array name sources into empty lists', () => {
    const missing = buildBaselineBody('body_1', {})
    expect(missing.face_names).toEqual([])
    expect(missing.edge_names).toEqual([])
    expect(missing.face_count).toBe(0)
    expect(missing.edge_count).toBe(0)

    const nonArray = buildBaselineBody('body_2', {
      mesh: { face_uuids: 'not-an-array' },
      edge_uuids: { not: 'an-array' },
    })
    expect(nonArray.face_names).toEqual([])
    expect(nonArray.edge_names).toEqual([])
  })
})
