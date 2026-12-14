// @vitest-environment node
//
// The sheet transaction's role classifier, pinned directly: a tracked sheet is
// refused because a feature names it, and the transaction's own store diff
// cannot tell a pattern's source from its merge target once either one was
// reshaped. This is the only place the add-target rule is observable.

import { describe, it, expect } from 'vitest'
import { partRoles } from '@/kernel/sheet/sheetTransaction'
import type { PartSolid } from '@/kernel/types3d'

type Dict = Record<string, unknown>

function part(id: string): PartSolid {
  return {
    id,
    created_by: 'ex_' + id,
    modified_by: [],
    shape: null,
    sketch_id: '',
    brep_diff: null,
    profile_queries: [],
  }
}

const STORE: Record<string, PartSolid> = {
  body_plate: part('body_plate'),
  body_boss: part('body_boss'),
}

const pattern = (fields: Dict): Dict => ({
  subject: 'body', source_body: '@body_boss', operation: 'add', ...fields,
})

describe('partRoles for the pattern subject', () => {
  it('names the source and a distinct merge target on an add', () => {
    const roles = partRoles('linear_pattern', pattern({ target_body: '@body_plate' }), STORE)
    expect(Object.fromEntries(roles)).toEqual({ body_boss: 'source', body_plate: 'target' })
  })

  it('keeps the source role when the target names the source itself', () => {
    const roles = partRoles('circular_pattern', pattern({ target_body: '@body_boss' }), STORE)
    expect(Object.fromEntries(roles)).toEqual({ body_boss: 'source' })
  })

  it('names only the source without a target', () => {
    const roles = partRoles('curve_pattern', pattern({}), STORE)
    expect(Object.fromEntries(roles)).toEqual({ body_boss: 'source' })
  })

  it('ignores a stored target on operation new', () => {
    const roles = partRoles('instance_pattern', pattern({ operation: 'new', target_body: '@body_plate' }), STORE)
    expect(Object.fromEntries(roles)).toEqual({ body_boss: 'source' })
  })

  it('names the target alone on the feature subject', () => {
    const roles = partRoles('linear_pattern', {
      subject: 'feature', source_features: ['@ex1'], target_body: '@body_plate',
    }, STORE)
    expect(Object.fromEntries(roles)).toEqual({ body_plate: 'target' })
  })
})
