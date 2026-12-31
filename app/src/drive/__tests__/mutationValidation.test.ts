// @vitest-environment node
//
// The drive boundary's mutation guard: an untyped JSON step is validated
// before it is cast to Mutation, so a typo, a missing field, a wrong JSON type
// or an internal type is a named step failure instead of a silent success.

import { describe, it, expect } from 'vitest'
import { MUTATION_CATALOG, setterFieldNames, setterFieldSchema, validateMutation } from '../mutationCatalog'
import type { Mutation } from '@/types/cad'
import { seedBuiltins } from '../headlessOps'
import { runHeadless } from '../headlessOps'

// A value the named field's schema accepts, so the field-name test is not also
// (accidentally) asserting that every field takes a number.
function validValueFor(type: Mutation['type'], field: string): unknown {
  // A pattern count includes the source; 2 is a settled valid value.
  if ((type === 'set_linear_pattern_field' || type === 'set_circular_pattern_field') && (field === 'count' || field === 'count_2')) return 2
  const schema = setterFieldSchema(type, field)
  if (schema === null) return 1
  if (Array.isArray(schema.enum)) return (schema.enum as unknown[])[0]
  if (Array.isArray(schema.anyOf)) {
    const types = (schema.anyOf as Array<{ type?: string }>).map(branch => branch.type)
    if (types.includes('array')) return ['@sk1']
    if (types.includes('boolean')) return true
    return 1
  }
  if (schema.type === 'boolean') return true
  if (schema.type === 'array') return ['@sk1']
  if (schema.type === 'object') return {}
  if (schema.type === 'number' || schema.type === 'integer') return 1
  return '@sk1'
}

function seededDoc() {
  return seedBuiltins({ version: 1, kind: 'part', features: [] })
}

describe('validateMutation', () => {
  it('refuses an unknown type and suggests the near miss', () => {
    const result = validateMutation({ type: 'add_fillett', featureId: 'f1' })
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'unknown-mutation' },
    })
    if (result.ok) throw new Error('unreachable')
    expect(result.error.message).toContain('add_fillet')
  })

  it('refuses a far-off type without inventing a suggestion', () => {
    const result = validateMutation({ type: 'frobnicate' })
    expect(result).toMatchObject({ ok: false, error: { code: 'unknown-mutation' } })
    if (result.ok) throw new Error('unreachable')
    expect(result.error.message).not.toContain('did you mean')
  })

  it('names the missing required field', () => {
    const result = validateMutation({ type: 'add_extrude', featureId: 'ex1', distance: 5 })
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    if (result.ok) throw new Error('unreachable')
    expect(result.error.message).toContain('sketchQuery')
  })

  it('names the missing revolve axis at the drive boundary', () => {
    const result = validateMutation({
      type: 'add_revolve', featureId: 'rv1', sketchQuery: '$sk1', angle: 90,
    })
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    if (result.ok) throw new Error('unreachable')
    expect(result.error.message).toContain('axis')
  })

  it('names the field with the wrong JSON type', () => {
    const result = validateMutation({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: '5',
    })
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    if (result.ok) throw new Error('unreachable')
    expect(result.error.message).toContain('distance')
  })

  it('refuses a taper that is neither a number nor an expression string', () => {
    const result = validateMutation({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 5, taper: {},
    })
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    if (result.ok) throw new Error('unreachable')
    expect(result.error.message).toContain('taper')
  })

  it('refuses a twist that is neither a number nor an expression string', () => {
    const result = validateMutation({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 5, twist: {},
    })
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    if (result.ok) throw new Error('unreachable')
    expect(result.error.message).toContain('twist')
  })

  it('refuses a lone edges selector object, since edges is a list field', () => {
    // The supported spelling is the one-entry list; a lone object is refused by
    // the catalog's array field type before any value rule or resolver sees it.
    for (const [type, extra] of [
      ['add_fillet', { radius: 1 }],
      ['add_chamfer', { distance: 1 }],
    ] as const) {
      const result = validateMutation({
        type, featureId: 'f1', edges: { selector: { kind: 'edge' } }, ...extra,
      })
      expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
      if (result.ok) throw new Error('unreachable')
      expect(result.error.message).toContain('edges')
      expect(result.error.message).toContain('must be array')
      expect(result.error.message).toContain('object')
    }
  })

  it('refuses an internal mutation type', () => {
    const result = validateMutation({ type: 'edit_session', featureId: 'f1' })
    expect(result).toMatchObject({ ok: false, error: { code: 'internal-mutation' } })
  })

  it('refuses prototype keys as unknown types instead of throwing', () => {
    for (const type of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
      const result = validateMutation({ type })
      expect(result).toMatchObject({ ok: false, error: { code: 'unknown-mutation' } })
    }
  })

  it('refuses an internal field on a visible mutation', () => {
    const result = validateMutation({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 5, insertAt: 0,
    })
    expect(result).toMatchObject({ ok: false, error: { code: 'internal-mutation' } })
    if (result.ok) throw new Error('unreachable')
    expect(result.error.message).toContain('insertAt')
  })

  it('refuses an internal field on a visible row that does not declare it', () => {
    const result = validateMutation({ type: 'rename_feature', featureId: 'f1', label: 'x', insertAt: 0 })
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    if (result.ok) throw new Error('unreachable')
    expect(result.error.message).toContain('insertAt')
  })

  it('refuses a drag snapshot on an unhidden drag mutation', () => {
    for (const type of ['move_entity', 'resize_circle']) {
      const result = validateMutation({
        type,
        featureId: 'sk1',
        entityId: 'e1',
        ...(type === 'move_entity' ? { delta: [1, 0] } : { radius: 3 }),
        solvedGeometry: { e1: [0, 0, 1, 0] },
      })
      expect(result).toMatchObject({ ok: false, error: { code: 'internal-mutation' } })
    }
  })

  it('accepts the app null clears that journals replay', () => {
    expect(validateMutation({
      type: 'set_hole_field', featureId: 'h1', field: 'thread', value: null,
    }, { allowInternal: true })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'set_circular_pattern_field', featureId: 'ca1', field: 'angle', value: null,
    }, { allowInternal: true })).toMatchObject({ ok: true })
  })

  it('refuses an out-of-schema setter field unless the replay path allows internal', () => {
    // An external script must not name a field the schema does not define. The
    // replay path re-applies the app's own journal, so it skips the check.
    const bogus = { type: 'set_hole_field', featureId: 'h1', field: 'bogus', value: 1 }
    expect(validateMutation(bogus)).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    expect(validateMutation(bogus, { allowInternal: true })).toMatchObject({ ok: true })
  })

  it('accepts null only where the union spells it', () => {
    expect(validateMutation({
      type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [1, 1], p0Ref: null,
    })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: null,
    })).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    // A setter's null is the documented clear of an optional field; a required
    // one refuses it (the key would be deleted and the loader default it).
    expect(validateMutation({
      type: 'set_extrude_field', featureId: 'ex1', field: 'up_to', value: null,
    })).toMatchObject({ ok: true })
    expect(validateMutation({
      type: 'set_revolve_field', featureId: 'rv1', field: 'angle', value: null,
    })).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    // An extrude distance is required only outside through_all, so only the
    // stored through_all feature takes the clear; a blind one still refuses it
    // (mutationValueRules pins both sides against the live document).
    const throughAll = seedBuiltins({
      version: 1,
      kind: 'part',
      features: [{
        id: 'ex1', kind: 'extrude',
        extrude: { sketch: '$sk1', operation: 'cut', termination: 'through_all' },
      }],
    })
    expect(validateMutation({
      type: 'set_extrude_field', featureId: 'ex1', field: 'distance', value: null,
    }, { doc: throughAll })).toMatchObject({ ok: true })
    // Internal plumbing is allowed only on the replay path, where the app's
    // own set_rollback payload can legitimately carry a null position.
    expect(validateMutation({ type: 'set_rollback', position: null }, { allowInternal: true }))
      .toMatchObject({ ok: true })
  })

  it('refuses a non-object and a missing type', () => {
    expect(validateMutation(null)).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    expect(validateMutation('add_sketch')).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    expect(validateMutation({ featureId: 'sk1' })).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
  })

  it('accepts a valid mutation unchanged', () => {
    const mutation = { type: 'add_sketch' as const, featureId: 'sk1', label: 'Sketch' }
    expect(validateMutation(mutation)).toEqual({ ok: true, mutation })
  })

  it('refuses the retired derive mutations as unknown and its retired placement fields by name', () => {
    for (const type of ['set_derive_part_field', 'add_derive_part_target', 'remove_derive_part_target']) {
      const result = validateMutation({ type, featureId: 'dv1' })
      expect(result).toMatchObject({ ok: false, error: { code: 'unknown-mutation' } })
      if (result.ok) throw new Error('unreachable')
      expect(result.error.message).toContain(type)
    }
    for (const [field, value] of [
      ['targets', ['@sk1']],
      ['orientation', 'fixed'],
      ['rotation', 90],
      ['flip', true],
    ] as const) {
      const result = validateMutation({
        type: 'add_derive_part', featureId: 'dv1', source: 'src', [field]: value,
      })
      expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
      if (result.ok) throw new Error('unreachable')
      expect(result.error.message).toContain(field)
    }
  })

  it('refuses k on an edge flange and names Convert as the place to set it', () => {
    for (const raw of [
      { type: 'add_sheet_edge_flange', featureId: 'fl1', edges: ['?e1'], k: 0.4 },
      { type: 'set_sheet_edge_flange_field', featureId: 'fl1', field: 'k', value: 0.4 },
    ]) {
      const result = validateMutation(raw)
      expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
      if (result.ok) throw new Error('unreachable')
      expect(result.error.message).toContain('Convert')
      expect(result.error.message).toContain('K-factor')
    }
  })
})

describe('set_*_field field names', () => {
  // Derived from the catalog, so a new setter kind joins this table without a
  // second hand-written list to keep in step.
  const setterTypes = Object.keys(MUTATION_CATALOG)
    .filter(type => type.startsWith('set_') && type.endsWith('_field'))

  // One field each kind's schema really defines, written by hand. It must NOT
  // be read through setterFieldNames: that is the function under test, and a
  // wrong FIELD_SETTER_KIND mapping would then agree with itself. A swapped
  // mapping makes the named field refuse below.
  type SetterType = Extract<Mutation['type'], `set_${string}_field`>
  const KNOWN_FIELD: Record<SetterType, string> = {
    set_plane_definition_field: 'mode',
    set_extrude_field: 'distance',
    set_revolve_field: 'angle',
    set_sweep_field: 'path',
    set_wrap_field: 'height',
    set_fillet_field: 'radius',
    set_chamfer_field: 'kind',
    set_shell_field: 'thickness',
    set_move_face_field: 'faces',
    set_boolean_field: 'keep_tools',
    set_linear_pattern_field: 'count',
    set_circular_pattern_field: 'angle',
    set_curve_pattern_field: 'spacing',
    set_instance_pattern_field: 'orientation',
    set_hole_field: 'diameter',
    set_surface_mark_field: 'length',
    set_transform_field: 'rotation_axis',
    set_mirror_field: 'keep_original',
    set_split_field: 'keep',
    set_variable_field: 'expression',
    set_helix_field: 'pitch',
    set_sheet_metal_start_field: 'k_factor',
    set_sheet_edge_flange_field: 'length',
    set_sheet_bend_field: 'angle',
    set_sheet_metal_end_field: 'result',
  }

  it('maps every catalog setter to its schema sub-definition', () => {
    expect(setterTypes.length).toBeGreaterThan(0)
    for (const type of setterTypes) {
      expect(setterFieldNames(type as Mutation['type']), type).not.toBeNull()
    }
  })

  it('names a known field for every catalog setter', () => {
    expect(Object.keys(KNOWN_FIELD).sort()).toEqual([...setterTypes].sort())
  })

  it.each(setterTypes)('%s refuses an unknown field and lists the valid ones', (type) => {
    const names = setterFieldNames(type as Mutation['type'])
    expect(names).not.toBeNull()
    expect(names!.length).toBeGreaterThan(0)
    const result = validateMutation({ type, featureId: 'f1', field: 'diameterx', value: 1 })
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    if (result.ok) throw new Error('unreachable')
    expect(result.error.message).toContain('diameterx')
    for (const name of names!) expect(result.error.message).toContain(name)
  })

  it('accepts one hand-named field per setter kind', () => {
    for (const [type, field] of Object.entries(KNOWN_FIELD)) {
      expect(validateMutation({ type, featureId: 'f1', field, value: validValueFor(type as Mutation['type'], field) }), `${type} ${field}`)
        .toMatchObject({ ok: true })
    }
  })

  it('refuses a field another kind defines, so a swapped mapping cannot pass', () => {
    // 'diameter' is the hole's field, 'distance' the extrude's: each setter must
    // refuse the other's, the check a bad FIELD_SETTER_KIND mapping fails.
    expect(validateMutation({ type: 'set_hole_field', featureId: 'h1', field: 'distance', value: 1 }))
      .toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    expect(validateMutation({ type: 'set_extrude_field', featureId: 'ex1', field: 'diameter', value: 1 }))
      .toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
  })

  it('names the hole field a typo meant and the fields that exist', () => {
    const result = validateMutation({ type: 'set_hole_field', featureId: 'h1', field: 'diameterx', value: 8 })
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    if (result.ok) throw new Error('unreachable')
    expect(result.error.message).toContain('diameterx')
    expect(result.error.message).toContain('diameter')
    expect(result.error.message).toContain('depth_mode')
    expect(result.error.message).toContain('sketch')
    // The row note rides the error: what the sketch must name, that a circle is
    // a profile and not a drill site, and that an empty value clears target and
    // the location list.
    expect(result.error.message).toContain('required')
    expect(result.error.message).toContain('A circle is a profile, not a drill site')
    expect(result.error.message).toContain('empty value clears')
    expect(result.error.message).toContain('`sketch` is stored as a list')
  })
})

// Ex019: a countersink's widened mouth is `cb_diameter` (one field for both
// styles), and the `cb_`/`cs_` prefix pair makes `cs_diameter` the first guess a
// script writer makes. The boundary refuses the misspelling and names the field
// it meant, so one call fixes it. No alias is accepted: the document keeps one
// spelling per meaning, and the hint is what teaches it (the same rule the select
// vocabulary follows in kernel/select/geometry.ts).
describe('an unknown field names the field it meant (Ex019)', () => {
  it('refuses cs_diameter on the inline add and names cb_diameter', () => {
    const result = validateMutation({
      type: 'add_hole', featureId: 'h1', style: 'countersink', cs_diameter: 0.25, cs_angle: 82,
    } as never)
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    if (result.ok) throw new Error('unreachable')
    expect(result.error.message)
      .toBe('mutation type "add_hole" has no field "cs_diameter"; did you mean "cb_diameter"?')
  })

  it('refuses cs_depth on the inline add and names cb_depth', () => {
    const result = validateMutation({
      type: 'add_hole', featureId: 'h1', style: 'counterbore', cs_depth: 3,
    } as never)
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    if (result.ok) throw new Error('unreachable')
    expect(result.error.message)
      .toBe('mutation type "add_hole" has no field "cs_depth"; did you mean "cb_depth"?')
  })

  it('names the same field on the setter, where the valid list also stands', () => {
    const result = validateMutation({ type: 'set_hole_field', featureId: 'h1', field: 'cs_diameter', value: 0.25 })
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    if (result.ok) throw new Error('unreachable')
    expect(result.error.message).toContain('has no field "cs_diameter"; did you mean "cb_diameter"?')
    // The countersink mouth guidance the field list cannot carry still rides along.
    expect(result.error.message).toContain('`countersink` reads `cb_diameter`')
  })

  it('invents no suggestion for a key no field is near', () => {
    const result = validateMutation({ type: 'add_hole', featureId: 'h1', mouth: 3 } as never)
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    if (result.ok) throw new Error('unreachable')
    expect(result.error.message).toBe('mutation type "add_hole" has no field "mouth"')
  })

  it('never suggests an internal field the boundary would refuse', () => {
    // `insertAt` is one edit away, but it is internal plumbing: the hint must
    // not send a script towards a key this same boundary refuses.
    const result = validateMutation({ type: 'add_sketch', featureId: 'sk1', insertAt2: 0 } as never)
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    if (result.ok) throw new Error('unreachable')
    expect(result.error.message).not.toContain('did you mean')
  })
})

describe('headless drive boundary', () => {
  it('stops at an unknown mutation and leaves the seeded doc unchanged', async () => {
    const result = await runHeadless({
      doc: seededDoc(),
      steps: [
        { mutation: { type: 'add_fillett', featureId: 'f1' } as never },
        { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'Sketch' } },
      ],
    })
    // The second step never ran, so only the refusal is recorded.
    expect(result.outcome.steps).toHaveLength(1)
    expect(result.outcome.steps[0]).toMatchObject({
      index: 0,
      kind: 'mutation',
      ok: false,
      error: { code: 'unknown-mutation' },
    })
    expect(result.ok).toBe(false)
    const empty = await runHeadless({ doc: seededDoc(), steps: [] })
    expect(result.docHash).toBe(empty.docHash)
  })

  it('reports a malformed step as an invalid-mutation outcome, not a crash', async () => {
    for (const step of [{}, { mutation: null }]) {
      const result = await runHeadless({ doc: seededDoc(), steps: [step as never] })
      expect(result.outcome.steps).toHaveLength(1)
      expect(result.outcome.steps[0]).toMatchObject({
        index: 0,
        ok: false,
        error: { code: 'invalid-mutation' },
      })
    }
    for (const step of [{ command: 123 }, { command: '' }]) {
      const result = await runHeadless({ doc: seededDoc(), steps: [step as never] })
      expect(result.outcome.steps[0]).toMatchObject({
        ok: false,
        error: { code: 'invalid-step' },
      })
    }
  })

  it('refuses prototype-key types through the headless step executor', async () => {
    for (const type of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
      const result = await runHeadless({ doc: seededDoc(), steps: [{ mutation: { type } as never }] })
      expect(result.outcome.steps[0]).toMatchObject({
        ok: false,
        error: { code: 'unknown-mutation' },
      })
    }
  })

  it('refuses internal plumbing sent as a script step', async () => {
    const result = await runHeadless({
      doc: seededDoc(),
      steps: [{
        mutation: { type: 'add_sketch', featureId: 'sk1', label: 'Sketch', insertAt: 0 } as never,
      }],
    })
    expect(result.outcome.steps[0]).toMatchObject({
      ok: false,
      error: { code: 'internal-mutation' },
    })
  })

  it('refuses a missing required field before the session sees it', async () => {
    const result = await runHeadless({
      doc: seededDoc(),
      steps: [{ mutation: { type: 'add_sketch' } as never }],
    })
    expect(result.outcome.steps[0]).toMatchObject({
      ok: false,
      error: { code: 'invalid-mutation' },
    })
    if (result.outcome.steps[0].error) expect(result.outcome.steps[0].error.message).toContain('featureId')
  })

  // Ex019 as a script step sees it: the recorded refusal of a countersink mouth
  // misspelling carries the field it meant, so the next call is a fix and not a
  // second guess.
  it('names the field a misspelled hole field meant through the headless step executor', async () => {
    const result = await runHeadless({
      doc: seededDoc(),
      steps: [{ mutation: { type: 'add_hole', featureId: 'h1', style: 'countersink', cs_diameter: 0.25 } as never }],
    })
    const step = result.outcome.steps[0]
    expect(step).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    if (step.error) expect(step.error.message).toContain('has no field "cs_diameter"; did you mean "cb_diameter"?')
  })
})

describe('target-list mutations refuse a featureId by teaching the shape', () => {
  for (const type of ['toggle_construction', 'delete'] as const) {
    it(`${type} names targets and the entity ref spelling`, () => {
      const result = validateMutation({ type, featureId: 'sk1' } as never)
      expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
      if (result.ok) throw new Error('unreachable')
      expect(result.error.message).toContain(`${type} takes only targets`)
      expect(result.error.message).toContain('remove featureId')
      expect(result.error.message).toContain('entity:<sketchId>:<entityId>')
      expect(result.error.message).toContain('["entity:')
    })
  }
})
