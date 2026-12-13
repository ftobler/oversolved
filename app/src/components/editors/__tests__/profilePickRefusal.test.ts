/**
 * A profile pick means "what this curve encloses", so a click on an entity that
 * can never close on its own is refused at the chip instead of being stored for
 * the build to reject. The same rule names the entity in the build's refusal:
 * a kind word and a per-kind ordinal, never the document id.
 */
import { describe, it, expect } from 'vitest'
import {
  EXTRUDE_SCHEMA,
  HOLE_SCHEMA,
  REVOLVE_SCHEMA,
  SWEEP_SCHEMA,
  WRAP_SCHEMA,
} from '@/components/editors/featureEditorSchemas'
import { profilePickRefusal, sketchOnlyProfilePickRefusal } from '@/components/editors/featureEditorSchemas'
import { entityDisplayName } from '@/kernel/features/shared/partRef'
import type { PickFieldDef } from '@/components/editors/widgets/fieldTypes'
import { makeAncestryQuery } from '@/kernel/query'
import revolve3 from '@/kernel/features/__fixtures__/revolve3.json'
import type { PartFeature } from '@/types/cad'

const SKETCH = {
  id: 'sk1',
  kind: 'sketch',
  label: 'Sketch 1',
  plane: '@builtin_plane_front',
  entities: [
    { id: 'l1', kind: 'line' },
    { id: 'c1', kind: 'circle' },
    { id: 'l2', kind: 'line' },
    { id: 'a1', kind: 'arc' },
    { id: 'e1', kind: 'ellipse' },
    { id: 'p1', kind: 'point' },
    { id: 's1', kind: 'spline' },
    { id: 'f1', kind: 'fit_spline' },
    { id: 'l3', kind: 'line' },
  ],
} as unknown as PartFeature

const FEATURES: PartFeature[] = [SKETCH]
const FACE = '?9;@body_ex1:flatface'
const EDGE = '?body_ex1:edge:0'
const LEGACY_FACE = '?9;@ex1face0:flatface'

// The report's document (bugreports/20261213_1708_revolve3.md) verbatim: the
// rule reads only its sketch rows, and the picked face is the +X side of the box
// after two revolves, whose ancestry names one line of sk1.
const REPORT_FEATURES = revolve3.features as unknown as PartFeature[]
const REPORT_FACE =
  '?15,19,9,15,7;@u|u_2e17e10813201fe8@KHkeUPuFJXmUr2p0MdjBdSs8@body_ex1' +
  '@sk1/CBwI0hYnpud6k1Be@cls_xp:flatface'
// The same ancestry shape without the report's revolve chain: a side face of an
// extrude from line l1.
const EXTRUDE_SIDE_FACE = makeAncestryQuery(['@body_ex1', '@sk1/l1'], 'flatface')
// A cylinder face of an extrude from circle c1: its ancestry names one entity,
// which used to read as a picked circle at the hole field.
const CYLINDER_FACE = makeAncestryQuery(
  ['@ex1', '@body_ex1', '@sk1/c1', '@cls_xp'],
  'cylinderface',
)

function refusal(selectionId: string): string | null {
  return profilePickRefusal(selectionId, FEATURES)
}

/** The one entity of a `?` area query, the form a fill click stores. */
function areaOf(eids: string[]): string {
  return makeAncestryQuery([...eids.map((eid) => `@sk1/${eid}`), 'surface:0', '@sk1'], 'flatface')
}

function fieldOf(schema: { fields: unknown[] }, key: string): PickFieldDef {
  const field = schema.fields.find(
    (candidate): candidate is PickFieldDef =>
      (candidate as PickFieldDef).type === 'pick' && (candidate as PickFieldDef).key === key,
  )
  if (field === undefined) throw new Error(`no pick field '${key}'`)
  return field
}

describe('profilePickRefusal', () => {
  it('refuses a line, an arc and a point with their own kind word', () => {
    // The reason names what was clicked, so the user reads why this curve is
    // not a profile instead of a claim about the feature.
    expect(refusal('entity:sk1:l1')).toContain('a line has no area of its own')
    expect(refusal('entity:sk1:a1')).toContain('an arc has no area of its own')
    expect(refusal('entity:sk1:p1')).toContain('a point has no area of its own')
    for (const id of ['l1', 'a1', 'p1']) {
      expect(refusal(`entity:sk1:${id}`)).toContain('pick the area beside it, or a closed curve such as a circle')
    }
  })

  it('accepts the kinds that close or may close', () => {
    // A circle and an ellipse always enclose an area; a spline closes when its
    // ends are coincident, which is a solve fact, so the build stays the judge.
    for (const id of ['c1', 'e1', 's1', 'f1']) {
      expect(refusal(`entity:sk1:${id}`)).toBeNull()
    }
  })

  it('refuses a `?` area pick that narrows to one open entity', () => {
    // Clicking the fill beside a lone curve is the same gesture as clicking the
    // curve when only one entity bounds the region.
    expect(refusal(areaOf(['l1']))).toContain('a line has no area of its own')
    expect(refusal(areaOf(['a1']))).toContain('an arc has no area of its own')
  })

  it('reads a vertex pick as the entity that owns the vertex', () => {
    // A vertex pick names the curve it sits on, so a line endpoint is the line
    // gesture and not an unnamed point: it must be refused the same way.
    expect(refusal('vertex:sk1:l1:start')).toContain('a line has no area of its own')
    expect(refusal('vertex:sk1:a1:center')).toContain('an arc has no area of its own')
    expect(refusal('vertex:sk1:c1:center')).toBeNull()
  })

  it('accepts a `?` area pick of a region and a whole-sketch ref', () => {
    expect(refusal(areaOf(['l1', 'l2', 'l3']))).toBeNull()
    expect(refusal('@sk1')).toBeNull()
    expect(refusal('?9;@builtin_plane_front:flatface')).toBeNull()
  })

  it('keeps every document id out of the sentence', () => {
    // Every entity in the fixture, refused or not: a sentence that comes back
    // must not name the sketch or any entity, including the ones it did not
    // refuse.
    const ids = ['sk1', 'l1', 'c1', 'l2', 'a1', 'e1', 'p1', 's1', 'f1', 'l3']
    for (const eid of ids.slice(1)) {
      const reason = refusal(`entity:sk1:${eid}`)
      if (reason === null) continue
      for (const id of ids) expect(reason, `${eid}: ${id}`).not.toContain(id)
    }
    expect(refusal(`vertex:sk1:l1:start`)).not.toContain('sk1')
  })

  it('lets the pick through when the feature list is not supplied', () => {
    // The rule can only look an entity up in the document, the same limit the
    // build-order guard has.
    expect(profilePickRefusal('entity:sk1:l1')).toBeNull()
  })

  it('refuses a part face when the profile already holds sketch areas', () => {
    const reason = profilePickRefusal(FACE, FEATURES, { sketch: ['@sk5'] })
    expect(reason).toContain('the profile already holds sketch areas; a part face cannot join them')
    expect(reason).toContain('Clear the profile to switch to part faces')
    for (const id of ['sk5', 'body_ex1', 'sk1']) expect(reason, id).not.toContain(id)
    // The part face need not carry a `body_` token: legacy and feature face
    // tokens are the forms viewport picks actually store.
    expect(profilePickRefusal(LEGACY_FACE, FEATURES, { sketch: ['@sk5'] })).toContain('a part face cannot join them')
  })

  it('refuses a sketch area when the profile already holds a part face', () => {
    const reason = profilePickRefusal(areaOf(['l1', 'l2', 'l3']), FEATURES, { sketch: [FACE] })
    expect(reason).toContain('the profile already holds part faces; a sketch area cannot join them')
    expect(reason).toContain('Clear the profile to switch to sketch areas')
    for (const id of ['sk5', 'body_ex1', 'sk1']) expect(reason, id).not.toContain(id)
    expect(profilePickRefusal(areaOf(['l1', 'l2', 'l3']), FEATURES, { sketch: [LEGACY_FACE] }))
      .toContain('a sketch area cannot join them')
  })

  it('keeps same-family picks and an empty profile', () => {
    expect(profilePickRefusal(FACE, FEATURES, { sketch: [] })).toBeNull()
    expect(profilePickRefusal(FACE, FEATURES, { sketch: [EDGE] })).toBeNull()
    expect(profilePickRefusal(areaOf(['l1', 'l2', 'l3']), FEATURES, { sketch: ['@sk5'] })).toBeNull()
    expect(profilePickRefusal('entity:sk1:c1', FEATURES, { sketch: ['@sk5'] })).toBeNull()
  })

  it('refuses a curved face query because a profile face must be flat', () => {
    // The surface kind rides in the query, so this is decidable without a solve.
    expect(profilePickRefusal('?9;@body_ex1:cylinderface', FEATURES)).toContain('a profile face must be flat')
    expect(profilePickRefusal('?9;@body_ex1:coneface', FEATURES)).toContain('a profile face must be flat')
    expect(profilePickRefusal(FACE, FEATURES)).toBeNull()
    // A wrapped face pick carries the same query the chip will store.
    expect(profilePickRefusal(`face:ex1:${FACE}`, FEATURES)).toBeNull()
    expect(profilePickRefusal('face:ex1:?9;@body_ex1:cylinderface', FEATURES)).toContain('a profile face must be flat')
    expect(profilePickRefusal('?e;@extrude1face0:cylinderface', FEATURES)).toContain('a profile face must be flat')
  })
})

describe('a part face is never narrowed to its source sketch entity', () => {
  it('accepts the report face as a revolve profile pick', () => {
    // The report: "i can't pick the selected face for revolve3". The face's
    // ancestry names line CBwI of sk1, but the click is on the box's side face.
    expect(fieldOf(REVOLVE_SCHEMA, 'sketch').validatePick!(REPORT_FACE, REPORT_FEATURES, { sketch: [] }))
      .toBeNull()
  })

  it('accepts an extrude side face as an extrude profile pick', () => {
    expect(fieldOf(EXTRUDE_SCHEMA, 'sketch').validatePick!(EXTRUDE_SIDE_FACE, FEATURES, { sketch: [] }))
      .toBeNull()
  })

  it('still refuses a sketch line pick with the no-area reason', () => {
    expect(fieldOf(EXTRUDE_SCHEMA, 'sketch').validatePick!('entity:sk1:l1', FEATURES, { sketch: [] }))
      .toContain('a line has no area of its own')
  })

  it('does not read a cylinder part face as a picked circle at the hole field', () => {
    expect(fieldOf(HOLE_SCHEMA, 'sketch').validatePick!(CYLINDER_FACE, FEATURES))
      .toBeNull()
  })
})

describe('profile field wiring', () => {
  it('all four profile fields carry a profile rule', () => {
    // Extrude and revolve build a face profile; sweep and wrap refuse every
    // picked face at build time, so their chips add the family gate on top of
    // the shared rule.
    expect(fieldOf(EXTRUDE_SCHEMA, 'sketch').validatePick).toBe(profilePickRefusal)
    expect(fieldOf(REVOLVE_SCHEMA, 'sketch').validatePick).toBe(profilePickRefusal)
    expect(fieldOf(SWEEP_SCHEMA, 'sketch').validatePick).toBe(sketchOnlyProfilePickRefusal)
    expect(fieldOf(WRAP_SCHEMA, 'sketch').validatePick).toBe(sketchOnlyProfilePickRefusal)
  })

  it('sweep and wrap accept sketch areas but no picked face', () => {
    const sweepRule = fieldOf(SWEEP_SCHEMA, 'sketch').validatePick!
    const wrapRule = fieldOf(WRAP_SCHEMA, 'sketch').validatePick!
    for (const rule of [sweepRule, wrapRule]) {
      expect(rule(areaOf(['l1', 'l2', 'l3']), FEATURES, { sketch: [] })).toBeNull()
      expect(rule(FACE, FEATURES, { sketch: [] })).toContain('pick a sketch area')
      expect(rule(FACE, FEATURES, { sketch: [] })).not.toContain('body_ex1')
    }
  })

  it('the sweep Path field keeps accepting a line or an arc', () => {
    // A path is a curve to follow, not an area: the profile rule would refuse
    // exactly what a sweep path wants.
    expect(fieldOf(SWEEP_SCHEMA, 'path').validatePick).toBeUndefined()
  })
})

describe('entityDisplayName', () => {
  const sketch = {
    id: 'sk9',
    kind: 'sketch',
    label: 'Sketch 9',
    entities: [
      { id: 'ln_a', kind: 'line' },
      { id: 'ci_b', kind: 'circle' },
      { id: 'ln_c', kind: 'line' },
      { id: 'ln_d', kind: 'line' },
      { id: 'ar_e', kind: 'arc' },
    ],
  } as unknown as PartFeature

  it('names an entity by its kind and per-kind ordinal in document order', () => {
    // The ordinal is the 1-based position among the entities OF THAT KIND, so a
    // circle between two lines never renumbers the lines.
    expect(entityDisplayName(sketch, 'ln_a')).toBe('line 1')
    expect(entityDisplayName(sketch, 'ln_c')).toBe('line 2')
    expect(entityDisplayName(sketch, 'ln_d')).toBe('line 3')
    expect(entityDisplayName(sketch, 'ci_b')).toBe('circle 1')
    expect(entityDisplayName(sketch, 'ar_e')).toBe('arc 1')
  })

  it('counts a projected entity as its base kind', () => {
    // A projection is a base-kind entity carrying a `source` query, not a
    // distinct kind, so it takes a number in the line sequence. Deliberate:
    // the ordinal counts what the user sees in the sketch, and the tree shows
    // the projected line like any other line.
    const projected = {
      id: 'skp',
      kind: 'sketch',
      entities: [
        { id: 'pl_one', kind: 'line', source: '?9;@body_ex1:edge' },
        { id: 'dl_two', kind: 'line' },
      ],
    } as unknown as PartFeature
    expect(entityDisplayName(projected, 'pl_one')).toBe('line 1')
    expect(entityDisplayName(projected, 'dl_two')).toBe('line 2')
  })

  it('returns null for an entity the sketch does not have', () => {
    expect(entityDisplayName(sketch, 'nope')).toBeNull()
  })

  it('does not print the id it was given', () => {
    for (const eid of ['ln_a', 'ci_b', 'ln_c', 'ln_d', 'ar_e']) {
      expect(entityDisplayName(sketch, eid)).not.toContain(eid)
    }
  })
})
