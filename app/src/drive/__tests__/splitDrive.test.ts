// @vitest-environment node
//
// The pure half of the split feature over the drive surface: the four catalog
// rows, their side rule, and the boundary refusals with their fixes. The Ex021
// practice script through a real kernel is splitDriveReal.test.ts.

import { describe, it, expect } from 'vitest'
import { emptyDriveDoc } from '../headlessOps'
import { mutationInfoOf, validateMutation } from '../mutationCatalog'
import { PART_DOC_SCHEMA_JSON } from '@/persistence/partDocSchema'

describe('the split mutation catalog', () => {
  it('lists the four mutations', () => {
    for (const type of ['add_split', 'set_split_field', 'add_split_body', 'remove_split_body'] as const) {
      expect(mutationInfoOf(type).summary.length).toBeGreaterThan(0)
    }
  })

  it('states the side rule on add_split and set_split_field', () => {
    for (const type of ['add_split', 'set_split_field'] as const) {
      const note = mutationInfoOf(type).note ?? ''
      expect(note, type).toContain('above')
      expect(note, type).toContain('below')
      expect(note, type).toContain('both')
      expect(note, type).toContain('OUTWARD')
    }
  })

  it('states that add_split defaults to both', () => {
    const add = mutationInfoOf('add_split')
    expect(add.note).toContain('Omitting `keep` defaults to `both`')
    expect(add.fields.keep.note).toContain('defaults to both when absent')
  })

  it('publishes split in the part-document schema', () => {
    expect(PART_DOC_SCHEMA_JSON).toContain('"split"')
    expect(PART_DOC_SCHEMA_JSON).toContain('"above"')
  })
})
describe('split boundary refusals', () => {
  function refusal(raw: Record<string, unknown>): string {
    // A document lets the plane check name the valid planes; without one the
    // boundary can only judge the value's shape.
    const result = validateMutation(raw, { doc: emptyDriveDoc() })
    if (result.ok) throw new Error(`expected a refusal for ${JSON.stringify(raw)}`)
    return result.error.message
  }

  it('refuses an unknown keep side, listing the three values', () => {
    const message = refusal({ type: 'add_split', featureId: 'sp1', keep: 'top' })
    expect(message).toContain('"above"')
    expect(message).toContain('"below"')
    expect(message).toContain('"both"')
  })

  it('refuses a plane name that is not a plane, listing the valid ones', () => {
    const message = refusal({ type: 'add_split', featureId: 'sp1', plane: 'top' })
    expect(message).toContain('@builtin_plane_top')
    expect(message).toContain('case-sensitive')
  })

  it('refuses bodies that are not a list', () => {
    expect(refusal({ type: 'add_split', featureId: 'sp1', bodies: '@ex1' })).toContain('bodies')
  })

  it('refuses an unknown set_split_field field', () => {
    expect(refusal({ type: 'set_split_field', featureId: 'sp1', field: 'side', value: 'above' }))
      .toContain('side')
  })
})
