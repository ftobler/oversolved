// A newly added feature arms its first pick field. A part field must arm as a
// part pick, or the Parts card keeps listing the preview and a row click cannot
// feed the chip of the feature the user just added.
import { describe, it, expect } from 'vitest'
import { FIRST_PICK_FIELD, firstEmptyPickField, firstPickField } from '@/pages/firstPickField'
import { EDITOR_SCHEMAS } from '@/components/editors/featureEditorSchemas'
import type { PartFeature } from '@/types/cad'

describe('firstPickField', () => {
  it('arms every part field as a part pick', () => {
    for (const kind of ['boolean', 'transform', 'mirror', 'split', 'delete_body']) {
      expect({ kind, names: firstPickField(kind)?.names }).toEqual({ kind, names: 'body' })
    }
  })

  it('leaves an element field without a names flag', () => {
    expect(firstPickField('extrude')).toEqual({ field: 'sketch', multi: true, names: undefined })
    expect(firstPickField('fillet')).toEqual({ field: 'edges', multi: true, names: undefined })
    expect(firstPickField('helix')).toEqual({ field: 'reference', names: undefined })
  })

  it('keeps the plane pick for a plain plane or sketch', () => {
    expect(firstPickField('plane')).toEqual({ field: 'plane', names: undefined })
    expect(firstPickField('sketch')).toEqual({ field: 'plane', names: undefined })
  })

  it('returns nothing for a kind with no armed field', () => {
    expect(firstPickField('variable')).toBeUndefined()
    expect(firstPickField('not_a_kind')).toBeUndefined()
  })

  it('names a field that exists in the kind\'s schema', () => {
    // The table duplicates the schema's field keys; this fails if a schema
    // renames or drops the field a kind arms first. Sketch and plane keep their
    // value outside a schema field bag (the sketch's top-level plane, the
    // plane's definition), so they are not schema picks to check.
    for (const [kind, firstPick] of Object.entries(FIRST_PICK_FIELD)) {
      if (kind === 'sketch' || kind === 'plane') continue
      const schema = EDITOR_SCHEMAS[kind]
      const field = schema?.fields.find(f => f.type === 'pick' && f.key === firstPick.field)
      expect({ kind, field: field?.type }).toEqual({ kind, field: 'pick' })
    }
  })
})

// The same table, read against the feature's stored value: an editor opens
// armed only when its first pick holds nothing yet, so a re-opened feature with
// picks is not pushed back to a step the user already took.
describe('firstEmptyPickField', () => {
  const fillet = (fillet: unknown): PartFeature =>
    ({ id: 'fil1', kind: 'fillet', fillet }) as PartFeature

  it('arms a fillet whose edge list is empty, absent or blank', () => {
    expect(firstEmptyPickField(fillet({ edges: [], radius: 1 }))).toEqual(firstPickField('fillet'))
    expect(firstEmptyPickField(fillet({ radius: 1 }))).toEqual(firstPickField('fillet'))
    expect(firstEmptyPickField(fillet({ edges: [null, ''], radius: 1 }))).toEqual(firstPickField('fillet'))
    expect(firstEmptyPickField(fillet(undefined))).toEqual(firstPickField('fillet'))
  })

  it('leaves a fillet with an edge alone', () => {
    const oneEdge = fillet({ edges: ['?9;@body_ex1:straightedge'], radius: 1 })
    expect(firstEmptyPickField(oneEdge)).toBeUndefined()
  })

  it('reads a list field through the schema normalize', () => {
    const extrude = (extrude: unknown): PartFeature =>
      ({ id: 'ex1', kind: 'extrude', extrude }) as PartFeature
    expect(firstEmptyPickField(extrude({ sketch: [], distance: 1 }))).toMatchObject({ field: 'sketch' })
    expect(firstEmptyPickField(extrude({ sketch: ['$sk1'], distance: 1 }))).toBeUndefined()
  })

  it('reads the sketch plane from the feature itself', () => {
    expect(firstEmptyPickField({ id: 'sk1', kind: 'sketch' })).toEqual(firstPickField('sketch'))
    expect(firstEmptyPickField({ id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front' })).toBeUndefined()
  })

  it('returns nothing for a kind not in the table', () => {
    expect(firstEmptyPickField({ id: 'v1', kind: 'variable', variable: { expression: 1 } } as PartFeature))
      .toBeUndefined()
  })
})
