// The transaction's cost gate: with no tracked body and a non-sheet kind the
// leaf runs plainly. Nothing is copied and no handle is retained under the
// transaction owner, so a non-sheet part pays nothing.

import { describe, it, expect } from 'vitest'
import { HandleTable } from '@/kernel/occ/handleTable'
import { runSheetTransaction } from '@/kernel/sheet/sheetTransaction'
import type { SheetState } from '@/kernel/sheet/sheetState'
import type { PartSolid } from '@/kernel/types3d'

const sheet = (status: 'tracked' | 'ended_frozen'): SheetState => ({
  start: 'sm1', status, seed: {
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
})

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
          start: 'sm1', status: 'tracked', seed: {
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
    // The second body arms the gate, but the leaf's own untracked body is not a
    // sheet, so it runs without a policy check or recognition.
    const result = runSheetTransaction(ctx(table, store), () => ({ status: 'ok' }))
    expect(result.status).toBe('ok')
    expect(table.liveCount()).toBe(1)
    table.disposeAll()
  })

  it('does not re-track an ended sheet when another body keeps the gate armed', () => {
    const table = new HandleTable()
    const shape = table.register({ delete: () => {} }, 'ex1')
    const store: Record<string, PartSolid> = {
      body_ex1: {
        id: 'body_ex1', created_by: 'ex1', modified_by: [], shape,
        sketch_id: 'sk1', brep_diff: null, profile_queries: [],
        sheet: sheet('tracked'),
      },
      body_ex2: {
        id: 'body_ex2', created_by: 'ex2', modified_by: [], shape,
        sketch_id: 'sk2', brep_diff: null, profile_queries: [],
        sheet: sheet('ended_frozen'),
      },
    }
    // A leaf that edits the ended body would make the transaction recognize it
    // again if it counted every sheet, not only the tracked ones.
    const endedShape = table.register({ delete: () => {} }, 'late')
    const result = runSheetTransaction(ctx(table, store), () => {
      store.body_ex2.shape = endedShape
      store.body_ex2.modified_by.push('late')
      return { status: 'ok', body_id: 'body_ex2' }
    })
    expect(result.status).toBe('ok')
    expect(store.body_ex2.sheet?.status).toBe('ended_frozen')
    table.disposeAll()
  })

  it('restores the superseded shape claim when a leaf replaced it before throwing', () => {
    const table = new HandleTable()
    const oldShape = table.register({ delete: () => {} }, 'ex1')
    const store: Record<string, PartSolid> = {
      body_ex1: {
        id: 'body_ex1', created_by: 'ex1', modified_by: ['ex1'], shape: oldShape,
        sketch_id: 'sk1', brep_diff: null, profile_queries: [], sheet: sheet('tracked'),
      },
    }
    // A leaf that re-seats the body releases the producing feature's claim on
    // the old handle before it throws. The checkpoint retains in the builder
    // usually hide that, so this direct call is what proves the rollback really
    // restores the record's handle claim.
    expect(() => runSheetTransaction(ctx(table, store), () => {
      const next = table.register({ delete: () => {} }, 'late')
      table.releaseFor(oldShape, 'ex1')
      store.body_ex1.shape = next
      store.body_ex1.modified_by.push('late')
      throw new Error('leaf boom')
    })).toThrow('leaf boom')
    expect(store.body_ex1.shape).toBe(oldShape)
    expect(table.has(oldShape)).toBe(true)
    expect(table.liveCount()).toBe(1)
    table.disposeAll()
  })
})
