// The checkpoint copy of `PartSolid.sheet` (spine, "Lifecycle"): plain data,
// deep-copied, so a checkpoint and the live body cannot share a model and a
// rollback to before Convert shows no sheet at all.

import { describe, it, expect } from 'vitest'
import { snapshotParts } from '@/kernel/builderSnapshot'
import type { PartSolid } from '@/kernel/types3d'
import type { SheetState } from '@/kernel/sheet/sheetState'

function sheetState(): SheetState {
  return {
    start: 'sm1',
    status: 'tracked',
    seed: {
      fixed_face: 'u_face', k: 0.44, thickness: null, default_radius: null,
      rips: [], bend_k: [], previous: { panels: [], bends: [] },
    },
    model: {
      thickness: 2, k_factor: 0.44, default_radius: 1, fixed_panel: 0,
      panels: [], bends: [], rips: [], forms: [], tolerance: 1e-5,
    },
    flat: {
      outer: [], holes: [], bend_lines: [], forms: [], bend_table: [],
      fixed_frame: { rot: [1, 0, 0, 0, 1, 0, 0, 0, 1], trans: [0, 0, 0] },
      area: 120, bbox: [[0, 0], [60, 2]], min_web: 10,
    },
    notes: [],
    roles: { face_roles: [], edge_roles: [] },
    face_uuids: ['u_face'],
    edge_uuids: [],
  }
}

function part(withSheet: boolean): PartSolid {
  return {
    id: 'body_ex1', created_by: 'ex1', modified_by: ['sm1'], shape: null,
    sketch_id: 'sk1', brep_diff: null, profile_queries: [],
    ...(withSheet && { sheet: sheetState() }),
  }
}

describe('the builder snapshot of a sheet', () => {
  it('copies the sheet deeply, so the snapshot cannot share a model', () => {
    const store = { body_ex1: part(true) }
    const snapshot = snapshotParts(store)
    expect(snapshot.body_ex1.sheet).toBeDefined()
    expect(snapshot.body_ex1.sheet).not.toBe(store.body_ex1.sheet)
    expect(snapshot.body_ex1.sheet!.model).not.toBe(store.body_ex1.sheet!.model)
    snapshot.body_ex1.sheet!.model!.thickness = 9
    snapshot.body_ex1.sheet!.flat!.area = 1
    expect(store.body_ex1.sheet!.model!.thickness).toBe(2)
    expect(store.body_ex1.sheet!.flat!.area).toBe(120)
  })

  it('a body copied from before the start carries no sheet', () => {
    const before = { body_ex1: part(false) }
    expect('sheet' in snapshotParts(before).body_ex1).toBe(false)
    const after = snapshotParts({ body_ex1: part(true) })
    expect(after.body_ex1.sheet?.status).toBe('tracked')
  })
})
