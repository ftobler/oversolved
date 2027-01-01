// @vitest-environment node
//
// The drive boundary of the transform translation kinds: catalog fields and
// notes, the value rules that refuse a field outside the active kind, and the
// setter's read of the stored document. Kernel geometry lives in
// transformTranslationReal.test.ts and transformMirrorBranches.test.ts.

import { describe, it, expect } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { emptyDriveDoc } from '../headlessOps'
import { mutationInfoOf, setterFieldNames, validateMutation } from '../mutationCatalog'
import { mutationHandlers } from '@/hooks/mutationDispatch'
import { SELECTION_AIDS, selectionAidFor } from '../selectionAids'

function refusal(raw: Record<string, unknown>, doc: PartDoc | null = null): string {
  const result = validateMutation(raw, doc === null ? {} : { doc })
  if (result.ok) throw new Error(`expected a refusal for ${JSON.stringify(raw)}`)
  return result.error.message
}

function docWith(transform: Record<string, unknown>): PartDoc {
  const doc = emptyDriveDoc()
  doc.features = [{ id: 'tr1', kind: 'transform', transform } as never]
  return doc
}

describe('the transform translation catalog', () => {
  it('publishes kind, the point pickers, the direction pick and the mode notes', () => {
    const add = mutationInfoOf('add_transform')
    for (const field of ['kind', 'translation', 'translation_from', 'translation_to', 'direction_query', 'distance', 'invert']) {
      expect(add.fields[field], field).toBeDefined()
    }
    for (const type of ['add_transform', 'set_transform_field'] as const) {
      const note = mutationInfoOf(type).note ?? ''
      expect(note, type).toContain('`kind`')
      expect(note, type).toContain('manual')
      expect(note, type).toContain('target')
      expect(note, type).toContain('direction_distance')
      expect(note, type).toContain('directive_length')
      expect(note, type).toContain('not read in directive_length')
      expect(note, type).toContain('legacy point-pair')
      expect(note, type).toContain('pick one of its points')
    }
    const setterFields = setterFieldNames('set_transform_field') ?? []
    for (const field of ['kind', 'translation', 'translation_from', 'translation_to', 'direction_query', 'distance', 'invert']) {
      expect(setterFields, field).toContain(field)
    }
    expect(add.fields.translation_from.note).toContain('{selector}')
    expect(add.fields.direction_query.note).toContain('{selector}')
  })

  it('lists the two point pickers and the direction query in the selection aids', () => {
    for (const type of ['add_transform', 'set_transform_field'] as const) {
      expect(SELECTION_AIDS[type]?.map(aid => aid.field ?? aid.path[0])).toEqual([
        'rotation_axis', 'translation_from', 'translation_to', 'direction_query', 'scale_center_from',
      ])
    }
    expect(selectionAidFor('set_transform_field', 'translation_from')).toBeDefined()
    expect(selectionAidFor('set_transform_field', 'translation_to')).toBeDefined()
    expect(selectionAidFor('set_transform_field', 'direction_query')).toBeDefined()
  })
})

describe('transform translation mode fields', () => {
  it('accepts each kind with its own fields', () => {
    for (const call of [
      { type: 'add_transform', featureId: 'tr1', kind: 'manual', translation: [1, 2, 3] },
      { type: 'add_transform', featureId: 'tr1', kind: 'target', translation_from: '@builtin_origin', translation_to: '?1' },
      { type: 'add_transform', featureId: 'tr1', kind: 'direction_distance', direction_query: '?1', distance: 5, invert: true },
      { type: 'add_transform', featureId: 'tr1', kind: 'directive_length', direction_query: '?1', invert: true },
    ]) {
      expect(validateMutation(call, { doc: emptyDriveDoc() }), JSON.stringify(call)).toMatchObject({ ok: true })
    }
    // The legacy pair with no kind stays the target pair.
    expect(validateMutation(
      { type: 'add_transform', featureId: 'tr1', translation_from: '@a', translation_to: '@b' },
      { doc: emptyDriveDoc() },
    )).toMatchObject({ ok: true })
  })

  it('refuses a translation field outside the active kind, by name', () => {
    expect(refusal({ type: 'add_transform', featureId: 'tr1', kind: 'target', translation: [1, 0, 0] }))
      .toContain('add_transform field "translation": translation is not read in target mode')
    expect(refusal({ type: 'add_transform', featureId: 'tr1', kind: 'manual', translation_from: '?1' }))
      .toContain('translation_from is not read in manual mode')
    expect(refusal({ type: 'add_transform', featureId: 'tr1', kind: 'direction_distance', translation: [1, 0, 0] }))
      .toContain('translation is not read in direction_distance mode')
    expect(refusal({ type: 'add_transform', featureId: 'tr1', kind: 'directive_length', distance: 5 }))
      .toContain('distance is not read in directive_length mode')
    // A lone point ref with no kind stays manual, so the ignored ref is refused.
    expect(refusal({ type: 'add_transform', featureId: 'tr1', translation_from: '?1' }))
      .toContain('translation_from is not read in manual mode')
  })

  it('refuses a negative distance and an unknown kind', () => {
    expect(refusal({
      type: 'add_transform', featureId: 'tr1', kind: 'direction_distance', direction_query: '?1', distance: -2,
    })).toContain('must be 0 or more')
    expect(refusal({ type: 'add_transform', featureId: 'tr1', kind: 'sideways' }))
      .toContain('sideways')
  })

  it('judges a setter against the kind stored on the document', () => {
    const target = docWith({ bodies: [], kind: 'target', translation_from: '@a', translation_to: '@b' })
    expect(refusal({ type: 'set_transform_field', featureId: 'tr1', field: 'translation', value: [1, 0, 0] }, target))
      .toContain('set_transform_field field "translation": translation is not read in target mode')
    expect(validateMutation(
      { type: 'set_transform_field', featureId: 'tr1', field: 'translation_from', value: '@c' }, { doc: target },
    )).toMatchObject({ ok: true })
    expect(validateMutation(
      { type: 'set_transform_field', featureId: 'tr1', field: 'kind', value: 'manual' }, { doc: target },
    )).toMatchObject({ ok: true })

    const manual = docWith({ bodies: [], kind: 'manual', translation: [0, 0, 0] })
    expect(refusal({ type: 'set_transform_field', featureId: 'tr1', field: 'direction_query', value: '?1' }, manual))
      .toContain('direction_query is not read in manual mode')
    // A null clear is the documented way to drop a field from another mode.
    expect(validateMutation(
      { type: 'set_transform_field', featureId: 'tr1', field: 'direction_query', value: null }, { doc: manual },
    )).toMatchObject({ ok: true })

    const distance = docWith({ bodies: [], kind: 'direction_distance', direction_query: '?1', distance: 5 })
    expect(refusal({ type: 'set_transform_field', featureId: 'tr1', field: 'distance', value: -1 }, distance))
      .toContain('must be 0 or more')
  })

  it('infers the legacy target pair on a stored document without kind', () => {
    const legacy = docWith({ bodies: [], translation_from: '@a', translation_to: '@b' })
    expect(refusal({ type: 'set_transform_field', featureId: 'tr1', field: 'translation', value: [1, 0, 0] }, legacy))
      .toContain('translation is not read in target mode')
    expect(validateMutation(
      { type: 'set_transform_field', featureId: 'tr1', field: 'translation_to', value: '@c' }, { doc: legacy },
    )).toMatchObject({ ok: true })
  })

  it('executes a legacy no-kind add with both point refs and keeps the document shape', () => {
    const doc = emptyDriveDoc()
    const mutation = {
      type: 'add_transform' as const, featureId: 'tr1',
      translation_from: '@builtin_origin', translation_to: '@sk1/p1/xy',
    }
    expect(validateMutation(mutation, { doc })).toMatchObject({ ok: true })
    mutationHandlers.add_transform(doc, mutation)
    const feature = doc.features?.find(entry => entry.id === 'tr1')
    expect(feature?.kind).toBe('transform')
    if (feature?.kind !== 'transform') return
    expect('kind' in feature.transform).toBe(false)
    expect(feature.transform.translation_from).toBe('@builtin_origin')
    expect(feature.transform.translation_to).toBe('@sk1/p1/xy')
  })

  it('skips the setter mode check when no stored transform can be read', () => {
    expect(validateMutation({
      type: 'set_transform_field', featureId: 'tr1', field: 'translation_from', value: '@builtin_origin',
    })).toMatchObject({ ok: true })
    const doc = emptyDriveDoc()
    doc.features = [{ id: 'ex1', kind: 'extrude', extrude: { sketch: [], distance: 1 } } as never]
    expect(validateMutation({
      type: 'set_transform_field', featureId: 'ex1', field: 'translation_from', value: '@builtin_origin',
    }, { doc })).toMatchObject({ ok: true })
  })

  it('keeps another kind\'s stored values when the kind changes', () => {
    const doc = emptyDriveDoc()
    mutationHandlers.add_transform(doc, {
      type: 'add_transform', featureId: 'tr1', kind: 'target',
      translation_from: '@builtin_origin', translation_to: '?1',
    })
    mutationHandlers.set_transform_field(doc, {
      type: 'set_transform_field', featureId: 'tr1', field: 'kind', value: 'manual',
    })
    const feature = doc.features?.find(entry => entry.id === 'tr1')
    expect(feature?.kind).toBe('transform')
    if (feature?.kind !== 'transform') return
    expect(feature.transform.kind).toBe('manual')
    expect(feature.transform.translation_from).toBe('@builtin_origin')
    expect(feature.transform.translation_to).toBe('?1')
  })
})
