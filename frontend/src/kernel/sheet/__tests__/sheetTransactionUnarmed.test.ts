// The transaction's cost gate: with no tracked body and a non-sheet kind the
// leaf runs plainly. Nothing is copied and no handle is retained under the
// transaction owner, so a non-sheet part pays nothing.

import { describe, it, expect } from 'vitest'
import { HandleTable } from '@/kernel/occ/handleTable'
import { runSheetTransaction } from '@/kernel/sheet/sheetTransaction'
import type { PartSolid } from '@/kernel/types3d'

// The unarmed path never touches OCC, the scope or the feature map; the test
// passes empty stand-ins so a stray read fails loudly.
const ctx = (table: HandleTable, store: Record<string, PartSolid>) => ({
  oc: {} as never,
  scope: {} as never,
  table,
  store,
  featureId: 'f1',
  kind: 'extrude',
  params: { operation: 'add' },
  featuresById: {},
})

describe('the sheet transaction unarmed', () => {
  it('runs the leaf without a record copy or a handle claim', () => {
    const table = new HandleTable()
    const shape = table.register({ delete: () => {} }, 'ex1')
    const store: Record<string, PartSolid> = {
      body_ex1: {
        id: 'body_ex1', created_by: 'ex1', modified_by: [], shape,
        sketch_id: 'sk1', brep_diff: null, profile_queries: [],
      },
    }
    let ran = 0
    const result = runSheetTransaction(ctx(table, store), () => {
      ran++
      return { status: 'ok', body_id: 'body_ex1' }
    })
    expect(ran).toBe(1)
    expect(result.status).toBe('ok')
    // No extra owner claim was minted, and the store is the same object.
    expect(table.liveCount()).toBe(1)
    expect(table.liveHandles()[0].owners).toEqual(['ex1'])
    expect(store.body_ex1.sheet).toBeUndefined()
    table.disposeAll()
  })

  it('runs a non-sheet leaf on a body without a sheet even when another body is tracked', () => {
    const table = new HandleTable()
    const shape = table.register({ delete: () => {} }, 'ex1')
    const store: Record<string, PartSolid> = {
      body_ex1: {
        id: 'body_ex1', created_by: 'ex1', modified_by: [], shape,
        sketch_id: 'sk1', brep_diff: null, profile_queries: [],
      },
      body_ex2: {
        id: 'body_ex2', created_by: 'ex2', modified_by: [], shape,
        sketch_id: 'sk2', brep_diff: null, profile_queries: [],
        sheet: {
          start: 'sm1', status: 'ended_frozen', seed: {
            fixed_face: null, k: 0.44, thickness: null, default_radius: null,
            rips: [], bend_k: [], previous: { panels: [], bends: [] },
          },
          model: {
            thickness: 2, k_factor: 0.44, default_radius: 1, fixed_panel: 0,
            panels: [], bends: [], rips: [], forms: [], tolerance: 1e-5,
          },
          flat: {
            outer: [], holes: [], bend_lines: [], forms: [], bend_table: [],
            fixed_frame: { rot: [1, 0, 0, 0, 1, 0, 0, 0, 1], trans: [0, 0, 0] },
            area: 0, bbox: [[0, 0], [0, 0]], min_web: 0,
          },
          notes: [], roles: { face_roles: [], edge_roles: [] },
          face_uuids: [], edge_uuids: [],
        },
      },
    }
    // `ended_frozen` does not arm the gate (only `tracked` does).
    const result = runSheetTransaction(ctx(table, store), () => ({ status: 'ok' }))
    expect(result.status).toBe('ok')
    expect(table.liveCount()).toBe(1)
    table.disposeAll()
  })
})
