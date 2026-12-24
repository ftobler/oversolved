// @vitest-environment node
//
// The catalog and schema notes the 2026-10-24 practice round found missing or
// wrong (plan mcp-practice-fixups-3, item F). Each note is generated where the
// rest of the catalog's notes are, so these pin the sentences a client reads.

import { describe, it, expect } from 'vitest'
import { MUTATION_CATALOG, mutationInfoOf, FIELD_SETTER_KIND, MUTATION_FAMILY, TANGENT_PAIR_NOTE, FIT_SPLINE_HANDLE_DOF_NOTE } from '../mutationCatalog'
import { ASSEMBLY_MUTATION_CATALOG } from '../assemblyMutationCatalog'
import { MATE_KINDS, mateParams } from '@/utils/mateKinds'
import type { MateKind } from '@/types/cad'
import { CONSTRAINT_BY_KIND } from '@/registry/constraintRegistry'
import type { Mutation, PartDoc, SketchFeature } from '@/types/cad'
import { featureParamsSchema } from '@/persistence/partDocSchema'
import { runHeadless, emptyDriveDoc } from '../headlessOps'
import { isVertexPointKey } from '@/types/vertexKeys'

// Every note text of every row: the row note plus each field note.
function allNotes(): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const [type, row] of Object.entries(MUTATION_CATALOG) as Array<[string, { note?: string; fields: Record<string, { note?: string }> }]>) {
    if (row.note !== undefined) out.push([type, row.note])
    for (const [field, info] of Object.entries(row.fields)) {
      if (info.note !== undefined) out.push([`${type}.${field}`, info.note])
    }
  }
  return out
}

describe('F1: constraint kinds named in notes', () => {
  it('lists exactly the registry kinds on add_constraint', () => {
    const note = mutationInfoOf('add_constraint').fields.kind.note!
    const listed = /one of: ([^.]+)\./.exec(note)![1].split(', ')
    expect(listed).toEqual([...CONSTRAINT_BY_KIND.keys()])
  })

  it('names no constraint kind the validator refuses', () => {
    // A backticked word right after "kind" or a "constraint kind ... e.g." phrase
    // is a constraint kind the note recommends.
    for (const [where, note] of allNotes()) {
      if (!/constraint/i.test(note)) continue
      for (const match of note.matchAll(/`([a-z_]+)`/g)) {
        const word = match[1]
        if (/kind|dimension|take/.test(note.slice(Math.max(0, match.index! - 40), match.index!))) {
          expect(CONSTRAINT_BY_KIND.has(word), `${where}: ${word}`).toBe(true)
        }
      }
    }
  })
})

describe('F3: variables are named by label', () => {
  it('says so on both variable rows and in the expression schema', () => {
    for (const type of ['add_variable', 'set_variable_field'] as const) {
      expect(mutationInfoOf(type).note, type).toContain('by the variable feature\'s `label`')
    }
    const schema = featureParamsSchema('extrude') as { properties: Record<string, { description?: string }> }
    // `distance` carries both the expression rule and its own blind-sweep
    // sentence; the inliner must concatenate them, not overwrite one.
    const distance = schema.properties.distance.description ?? ''
    expect(distance).toContain('`label`')
    expect(distance).toContain('blind')
  })
})

describe('F4: symmetric extrude distance', () => {
  it('names distance as the total on both extrude rows', () => {
    for (const type of ['add_extrude', 'set_extrude_field'] as const) {
      expect(mutationInfoOf(type).note, type).toContain('`distance` as the TOTAL length, half on each side')
    }
  })
})

describe('switching an extrude to cut', () => {
  it('names the direction flip on the setter row only', () => {
    const note = mutationInfoOf('set_extrude_field').note!
    expect(note).toContain('flips `direction: normal` to `reverse`')
    expect(note).toContain('flips `reverse` back to `normal`')
    expect(note).toContain('set `direction` after `operation` to override')
    // An inline add stores what it is given, so the add row must not promise a
    // flip the reducer never applies there.
    expect(mutationInfoOf('add_extrude').note).not.toContain('flips `direction: normal`')
  })
})

describe('up-to termination on both extrude rows', () => {
  it('names termination and up_to, and how up_to names a plane or face', () => {
    for (const type of ['add_extrude', 'set_extrude_field'] as const) {
      const note = mutationInfoOf(type).note!
      expect(note, type).toContain('`termination: up_to`')
      expect(note, type).toContain('`up_to`')
      expect(note, type).toContain('@<planeId>')
      expect(note, type).toContain('face query from `select`')
      expect(note, type).toContain("viewport's `@<bodyId>/face/<n>` fallback")
      expect(note, type).toContain('fails the feature instead of falling back')
      expect(note, type).toContain('sketch point ref')
      expect(note, type).toContain('nothing was built')
      expect(note, type).not.toContain('used blind distance')
      expect(note, type).toContain('up_to has no target')
      expect(note, type).toContain('read only when')
    }
  })

  it('keeps the add-time solve failure on the add row only', () => {
    expect(mutationInfoOf('add_extrude').note).toContain('add does not merge with any existing part')
    expect(mutationInfoOf('add_extrude').note).toContain('cut has no existing part to cut into')
    expect(mutationInfoOf('set_extrude_field').note).not.toContain('add does not merge with any existing part')
    expect(mutationInfoOf('set_extrude_field').note).not.toContain('cut has no existing part to cut into')
  })

  it('offers both fields inline on add_extrude', () => {
    const add = mutationInfoOf('add_extrude')
    expect(add.fields.termination).toBeDefined()
    expect(add.fields.up_to).toBeDefined()
    expect(add.fields.termination.required).toBe(false)
    expect(add.fields.up_to.required).toBe(false)
    expect(add.fields.up_to.note).toContain('@<bodyId>/face/<n>')
    expect(add.fields.up_to.note).toContain("viewport's `@<bodyId>/face/<n>` fallback")
    expect(add.fields.up_to.note).toContain('sketch point ref')
    expect(add.fields.up_to.note).toContain('otherwise it is ignored')
    expect(add.fields.up_to.note).toContain('null or empty value clears it')
  })

  it('carries termination and up_to from the inline add into the document', async () => {
    const result = await runHeadless({
      doc: emptyDriveDoc(),
      steps: [{
        mutation: {
          type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 10,
          termination: 'up_to', up_to: '@builtin_plane_front',
        },
      }],
    })
    const feature = result.doc!.features!.find(entry => entry.id === 'ex1')
    expect(feature).toMatchObject({
      kind: 'extrude',
      extrude: { termination: 'up_to', up_to: '@builtin_plane_front' },
    })
  })
})

describe('extrude distance under up_to and up_to_next', () => {
  it('says the length comes from the target, not the stored distance', () => {
    const note = mutationInfoOf('add_extrude').fields.distance.note!
    expect(note).toContain('`up_to` and `up_to_next`')
    expect(note).toContain('not read as the length')
    expect(note).toContain('Any non-zero value builds the same solid')
    for (const type of ['add_extrude', 'set_extrude_field'] as const) {
      expect(mutationInfoOf(type).note, type).toContain('not read as the length')
      expect(mutationInfoOf(type).note, type).toContain('0 is still refused')
    }
  })
})

describe('extrude taper notes', () => {
  it('names the sign, the wall rule and both refusals on both extrude rows', () => {
    for (const type of ['add_extrude', 'set_extrude_field'] as const) {
      const note = mutationInfoOf(type).note!
      expect(note, type).toContain('`taper`')
      expect(note, type).toContain('positive narrows')
      expect(note, type).toContain('negative widens')
      expect(note, type).toContain('holes included')
      expect(note, type).toContain('`termination:')
      expect(note, type).toContain('symmetric, up_to, up_to_next and through_all are refused')
      expect(note, type).toContain('collapses the profile')
    }
  })

  it('offers taper inline on add_extrude and carries it into the document', async () => {
    const add = mutationInfoOf('add_extrude')
    expect(add.fields.taper).toBeDefined()
    expect(add.fields.taper.required).toBe(false)
    expect(add.fields.taper.note).toContain('Degrees of draft')
    const result = await runHeadless({
      doc: emptyDriveDoc(),
      steps: [{
        mutation: {
          type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 10, taper: 15,
        },
      }],
    })
    const feature = result.doc!.features!.find(entry => entry.id === 'ex1')
    expect(feature).toMatchObject({ kind: 'extrude', extrude: { taper: 15 } })
  })
})

describe('extrude twist notes', () => {
  it('names the axis, the sign, the hole rule and the refusals on both extrude rows', () => {
    for (const type of ['add_extrude', 'set_extrude_field'] as const) {
      const note = mutationInfoOf(type).note!
      expect(note, type).toContain('`twist`')
      expect(note, type).toContain('TOTAL rotation')
      expect(note, type).toContain('right-handed about the direction of travel')
      expect(note, type).toContain('holes twist with the profile')
      expect(note, type).toContain('refused together with a taper')
      expect(note, type).toContain('bounded at 7200 degrees')
    }
  })

  it('offers twist inline on add_extrude and carries it into the document', async () => {
    const add = mutationInfoOf('add_extrude')
    expect(add.fields.twist).toBeDefined()
    expect(add.fields.twist.required).toBe(false)
    expect(add.fields.twist.note).toContain('TOTAL rotation')
    const result = await runHeadless({
      doc: emptyDriveDoc(),
      steps: [{
        mutation: {
          type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 40, twist: 90,
        },
      }],
    })
    const feature = result.doc!.features!.find(entry => entry.id === 'ex1')
    expect(feature).toMatchObject({ kind: 'extrude', extrude: { twist: 90 } })
  })
})

describe('through-all termination on both extrude rows', () => {
  it('names through_all, the absent distance and the merge_target narrowing', () => {
    for (const type of ['add_extrude', 'set_extrude_field'] as const) {
      const note = mutationInfoOf(type).note!
      expect(note, type).toContain('`termination: through_all`')
      expect(note, type).toContain('stores no `distance`')
      expect(note, type).toContain('a passed one is dropped and named in the step note')
      expect(note, type).toContain('`merge_target` narrows the reach')
      expect(note, type).toContain('`operation` must be `cut`')
      expect(note, type).toContain('`direction: symmetric` cuts through all material on BOTH sides')
    }
  })

  it('names the setter operation preselection and its shared flip', () => {
    const note = mutationInfoOf('set_extrude_field').note!
    expect(note).toContain('preselects `operation: cut`')
    expect(note).toContain('takes the same `direction` flip')
    expect(note).toContain('leaving `through_all` switches nothing back')
  })

  it('lists through_all on the inline add field and marks distance optional there', () => {
    const note = mutationInfoOf('add_extrude').fields.termination.note!
    expect(note).toContain('blind | up_to | up_to_next | through_all')
    expect(note).toContain('stores no `distance`')
    expect(note).toContain('`merge_target` narrows the reach')
    expect(note).toContain('`direction: symmetric` cutting both sides')
    const distance = mutationInfoOf('add_extrude').fields.distance
    expect(distance.required).toBe(false)
    expect(distance.note).toContain('unless `termination` is `through_all`')
  })
})

describe('helix reply placement', () => {
  it('names the curves map and the start/end refs on add_helix', () => {
    const note = mutationInfoOf('add_helix').note!
    expect(note).toContain('`curves.<id>`')
    expect(note).toContain('`@<id>/start`')
    expect(note).toContain('`@<id>/end`')
    expect(note).toContain('climb direction')
    expect(note).toContain('`direction: reverse`')
  })

  it('names the reference kinds a helix accepts', () => {
    // F2 of the Ex025 run: the row named no valid reference at all, so a client
    // had to guess between a face, an edge and a sketch curve.
    const note = mutationInfoOf('add_helix').fields.reference.note!
    expect(note).toContain('cylindrical face')
    expect(note).toContain('circular or straight edge')
    expect(note).toContain('sketch circle or line')
  })
})

// Batch B docs findings: the sentences a client reads when it sends an empty
// value or draws a profile whose loops cross.
describe('batch B: the empty clear and the profile fill rule', () => {
  it('names the hole target and location list as the fields an empty value clears', () => {
    for (const type of ['add_hole', 'set_hole_field'] as const) {
      const note = mutationInfoOf(type).note!
      expect(note, type).toContain('empty value clears the `target` pick')
      expect(note, type).toContain('clears `sketch` to an empty location list')
      expect(note, type).toContain('`sketch` is stored as a list')
      expect(note, type).toContain('refuses an empty value instead of silently reverting')
    }
    // The value note names exactly the fields the value tables clear, so it
    // cannot promise a clear the boundary refuses or omit a list clear.
    expect(mutationInfoOf('set_hole_field').fields.value.note)
      .toContain('An empty value clears `target` or `sketch` and is refused for every other field')
    expect(mutationInfoOf('set_extrude_field').fields.value.note)
      .toContain('An empty value clears `up_to` and is refused for every other field')
    expect(mutationInfoOf('set_mirror_field').fields.value.note)
      .toContain('it is the clear of no field of this kind')
  })

  it('says a hole drills points and a circle is a profile', () => {
    for (const type of ['add_hole', 'set_hole_field'] as const) {
      const note = mutationInfoOf(type).note!
      expect(note).toContain('non-construction points are drilled')
      expect(note).toContain('A projected point (an `add_projected_entity` of kind point) is one of them')
      expect(note).toContain('A circle is a profile, not a drill site')
      expect(note).toContain('circles-only or construction-points-only sketch')
      expect(note).toContain('operation: cut')
    }
    expect(mutationInfoOf('add_hole').fields.target.note).toContain('An empty string means absent')
    expect(mutationInfoOf('add_hole').fields.sketch.note).toContain('A circle is a profile, not a drill site')
  })

  it('states the even/odd fill rule on every profile field', () => {
    // The sweep rows read two forms with their own loop rules, so they carry
    // their own note and are asserted below instead of the extrude fill rule.
    const sweepRows = new Set(['add_sweep.sketchQuery', 'add_sweep_profile.sketchQuery'])
    const notes = allNotes().filter(([where]) => where.endsWith('.sketchQuery') && !sweepRows.has(where))
    expect(notes.length).toBeGreaterThan(3)
    for (const [where, note] of notes) {
      expect(note, where).toContain('nested inside another is a hole')
      expect(note, where).toContain('cross each other are filled as their union')
      expect(note, where).toContain('no warning')
      expect(note, where).toContain('enclosed between touching loops is filled too')
      expect(note, where).toContain('draw a frame as an outer and an inner loop')
    }
  })
})

// The profile ref grammar is the same on every profile and path field, so a
// pick that works on add_extrude is not refused on add_sweep_profile. The sweep
// row also says what a multisection section is and how a hole is worked around.
describe('profile refs and the multisection limits', () => {
  it('names the whole-sketch, one-loop and area forms on the sweep fields', () => {
    for (const where of ['add_sweep.sketchQuery', 'add_sweep_profile.sketchQuery', 'add_sweep.pathQuery', 'add_sweep_path.pathQuery'] as const) {
      const [type, field] = where.split('.') as [string, string]
      const note = mutationInfoOf(type as Mutation['type']).fields[field].note!
      expect(note, where).toContain('`$<sketchId>`')
      expect(note, where).toContain('`@<sketchId>`')
      expect(note, where).toContain('`entity:<sketchId>:<entityId>`')
      expect(note, where).toContain('`?` area query')
      // The same note serves a profile and a sweep path; only a profile needs
      // the curve closed, so the note must not call every one-curve ref closed.
      expect(note, where).toContain('one curve, closed for a profile')
    }
    expect(mutationInfoOf('add_sweep').fields.sketchQuery.note!).toContain('one ref per curve')
  })

  it('points a loft search at sweep.multisection and gives the hole workaround', () => {
    const note = mutationInfoOf('add_sweep').note!
    for (const text of [
      'multisection',
      'pierced by the path',
      'outer loop',
      'hole',
      'entity:<sketchId>:<entityId>',
      'merge_target',
      'There is no loft feature',
    ]) {
      expect(note, text).toContain(text)
    }
  })

  it('gives the sweep profile field its own loop rule and the offset band on both rows', () => {
    // A multisection classifies loops by containment only, so the extrude
    // union sentence would be false here; the one-profile placement rule sits
    // beside it because both forms read this field.
    for (const type of ['add_sweep', 'add_sweep_profile'] as const) {
      const note = mutationInfoOf(type).fields.sketchQuery.note!
      expect(note, type).toContain('takes each outer loop a section sketch draws as one section')
      expect(note, type).toContain('loops that cross each other are NOT unioned here')
      expect(note, type).toContain('draw one closed outer loop per section')
      expect(note, type).toContain('from the path start as drawn')
      expect(note, type).toContain('within its own size of a path crossing')
      expect(note, type).toContain('5 degrees or more')
      expect(note, type).toContain('profile lying along the path is refused, not built')
      // The old containment sentence promised a crossing inside the profile,
      // which refused the ordinary offset thread profile.
      expect(note, type).not.toContain('the path to cross the profile\'s plane inside the profile')
      expect(note, type).not.toContain('cross each other are filled as their union')
    }
  })
})

// Review of the batch B notes: the plane definition setter's value note first
// repeated the feature-setter sentence "a null value clears the field (the key
// is deleted)". The wire refuses null for that mutation and no applier path
// deletes a definition key, so the note now says what happens.
describe('batch B review: the plane definition note', () => {
  it('says a null is refused and that the mutation cannot delete a field', () => {
    const note = mutationInfoOf('set_plane_definition_field').fields.value.note!
    expect(note).toContain('An empty value is refused')
    expect(note).toContain('A null value is refused too')
    expect(note).toContain('cannot delete a plane definition field')
    expect(note).not.toContain('null value clears the field')
    expect(note).not.toContain('the key is deleted')
  })

  // "null clears any field" over-promises: the boundary admits null even on a
  // required field and the setter deletes it, so the sentence is scoped to the
  // optional fields where the clear is also the documented contract.
  it('scopes every null-clear sentence to optional fields', () => {
    for (const type of ['add_hole', 'set_hole_field'] as const) {
      expect(mutationInfoOf(type).note!, type).toContain('null clears an optional field the same way')
    }
    for (const type of Object.keys(FIELD_SETTER_KIND) as Mutation['type'][]) {
      if (type === 'set_plane_definition_field') continue
      const note = mutationInfoOf(type).fields.value.note ?? ''
      expect(note, type).toContain('A null value clears an optional field (the key is deleted)')
      expect(note, type).not.toContain('null value clears the field')
    }
  })

  // 'An empty string means absent' is wording for the add_hole payload field;
  // the setter's value note must not read as if "" names a missing field key
  // on every field.
  it('keeps the add-only empty-absent sentence off the setter value note', () => {
    expect(mutationInfoOf('add_hole').fields.target.note).toContain('An empty string means absent')
    expect(mutationInfoOf('set_hole_field').fields.value.note).not.toContain('An empty string means absent')
  })
})

// Ex019: the widened mouth is one field for both styles, so the note says there
// is no `cs_diameter` rather than leaving the cb_/cs_ prefix pair to guess from.
describe('Ex019: the hole note names the mouth field once', () => {
  it('states that no cs_diameter exists on both hole rows', () => {
    for (const type of ['add_hole', 'set_hole_field'] as const) {
      expect(mutationInfoOf(type).note!, type).toContain('there is no `cs_diameter`')
    }
  })
})

describe('F7: merge_target spelling', () => {
  it('names the bare part id and the delta row field on every merge_target row', () => {
    for (const type of ['add_extrude', 'set_extrude_field', 'set_revolve_field'] as const) {
      const note = mutationInfoOf(type).note!
      expect(note, type).toContain('bare part id')
      expect(note, type).toContain('`merge_target`')
      expect(note, type).toContain('`body`')
    }
  })

  // The touch warning now fires for a body that only shares a face with the new
  // solid, which the volume probe cannot see, so the merge_target note must not
  // read as "an overlap is what the warning requires".
  it('says a shared face is enough for the extrude touch warning', () => {
    for (const type of ['add_extrude', 'set_extrude_field'] as const) {
      const note = mutationInfoOf(type).note!
      expect(note, type).toContain('only shares a face')
      expect(note, type).toContain('touch warning')
      expect(note, type).toContain('overlap is not required')
    }
  })
})

describe('F12: face-sketch frame on the first read', () => {
  it('the add_sketch row and its plane field name the centroid origin and the frames map', () => {
    const row = mutationInfoOf('add_sketch')
    for (const text of [row.note!, row.fields.plane.note!]) {
      expect(text).toContain('origin = face centroid')
      expect(text).toContain('`frames`')
    }
  })
})

describe('F5: add_center_rect created ids', () => {
  it('documents the order the mutation actually creates', async () => {
    expect(mutationInfoOf('add_center_rect').note).toContain('bottom, right, top, left')
    const result = await runHeadless({
      doc: emptyDriveDoc(),
      steps: [
        { mutation: { type: 'add_sketch', featureId: 'sk1', plane: '@builtin_plane_front' } },
        { mutation: { type: 'add_center_rect', featureId: 'sk1', center: [0, 0], corner: [5, 3] } },
      ],
    })
    const ids = result.outcome.steps[1].createdIds
    const sketch = result.doc!.features!.find(feature => feature.id === 'sk1') as SketchFeature
    const entityIds = ids.filter(id => sketch.entities!.some(entity => entity.id === id))
    expect(entityIds).toHaveLength(5)
    const [bottom, right, top, left, centre] = entityIds.map(id => sketch.initial![id])
    expect([bottom[1], bottom[3]]).toEqual([-3, -3])
    expect([right[0], right[2]]).toEqual([5, 5])
    expect([top[1], top[3]]).toEqual([3, 3])
    expect([left[0], left[2]]).toEqual([-5, -5])
    expect(centre).toEqual([0, 0])
  })
})

// Ex017: the shell note mapped CadQuery's signed thickness and stopped there,
// which reads as "same result". Our wall joins sharp (OCC intersection join) and
// CadQuery's shell defaults to kind="arc", so an outward shell of a sharp part
// differs by the edge rounds. The note has to name the join it builds.
describe('Ex017: the shell note names the join', () => {
  it('states the sharp join, the arc-join difference, and the arc fallback', () => {
    for (const type of ['add_shell', 'set_shell_field'] as const) {
      const note = mutationInfoOf(type).note!
      expect(note, type).toContain('sharp')
      expect(note, type).toContain('intersection join')
      expect(note, type).toContain('arc')
      expect(note, type).toContain('kind="arc"')
      // The sign mapping stays, but it no longer reads as an equivalence.
      expect(note, type).toContain('positive -> `outward`')
      expect(note, type).toContain('negative -> `inward`')
      expect(note, type).not.toContain('same result')
      expect(note, type).not.toContain('the same volume')
    }
  })

  it('names the sharp-to-arc fallback the kernel still uses, as a warning', () => {
    // `join` is now a choice, but the default sharp build still retries arc
    // when the sharp offset genuinely refuses; the note says so and says the
    // substitution is reported as a warning, because the corners are not the
    // authored ones.
    for (const type of ['add_shell', 'set_shell_field'] as const) {
      const note = mutationInfoOf(type).note!
      expect(note, type).toContain('falls back to arc only when it genuinely refuses')
      expect(note, type).toContain('solver_warning')
      expect(note, type).toContain('join: "arc"')
      expect(note, type).toContain('never a silent sharp fallback')
    }
  })
})

describe('edge pick lists name the selector entry form', () => {
  it('names it on both rows and in both edges field notes', () => {
    for (const type of ['add_fillet', 'add_chamfer'] as const) {
      const info = mutationInfoOf(type)
      expect(info.note, type).toContain('{selector: <a select selector>}')
      expect(info.note, type).toContain('one entry per edge it matches')
      expect(info.note, type).toContain('document stores only query strings')
      expect(info.fields.edges.note, type).toContain('{selector}')
      expect(info.fields.edges.note, type).toContain('edges: [{selector: ...}]')
    }
  })
})

describe('F2: apply_offset side', () => {
  it('states the side relative to the loop', () => {
    const note = mutationInfoOf('apply_offset' as Mutation['type']).note!
    expect(note).toContain('out of the region')
    expect(note).toContain('whatever the winding')
    expect(note).toContain('open selection')
  })
})

// The assembly catalog's mate notes are hand-written prose against mateParams.
// The claims cannot be regenerated mechanically (kinds reading the same list
// share one clause), so the claims are parsed and DERIVED: every clause's
// subject kinds must list exactly the params mateParams gives them, and every
// kind must be covered, so the next parameter-table change fails here instead
// of leaving the prose behind.
function mateParamClaims(note: string): Array<[string[], string[]]> {
  const intro = '(see mateParams): '
  const last = 'copy_rotation reads ratio'
  const start = note.indexOf(intro)
  const end = note.indexOf(last)
  expect(start, 'MATE_PARAM_NOTE intro').toBeGreaterThanOrEqual(0)
  expect(end, 'MATE_PARAM_NOTE last clause').toBeGreaterThan(start)
  return note
    .slice(start + intro.length, end + last.length)
    .split('; ')
    .map(clause => {
      const parsed = /^(.*) reads? (.*)$/.exec(clause)
      expect(parsed, `MATE_PARAM_NOTE clause "${clause}"`).not.toBeNull()
      const [, subjects, listed] = parsed!
      return [subjects.split(' and '), listed === 'none' ? [] : listed.split(', ')] as [string[], string[]]
    })
}

describe('assembly catalog: mate param claims', () => {
  it('states exactly the mateParams table in every note that shares MATE_PARAM_NOTE', () => {
    for (const type of ['add_mate', 'update_mate'] as const) {
      const claims = mateParamClaims(ASSEMBLY_MUTATION_CATALOG[type].note!)
      const covered = new Set(claims.flatMap(([kinds]) => kinds))
      expect([...covered].sort(), type).toEqual([...MATE_KINDS].sort())
      for (const [kinds, params] of claims) {
        for (const kind of kinds) {
          expect(params, `${type} note claim for ${kind}`).toEqual([...mateParams(kind as MateKind)])
        }
      }
    }
  })

  // Two practice runs read "capture freezes flip and angle" as covering a
  // rotating hinge and authored an absolute angle as if it opened from the
  // seed. The exception and the reported roll must stay in the prose.
  it('states that a rotating capture locks nothing and reports the seed roll', () => {
    for (const type of ['add_mate', 'set_mate_ref'] as const) {
      const note = ASSEMBLY_MUTATION_CATALOG[type].fields.capture.note!
      expect(note, type).toContain('A rotating mate never captures an angle')
      expect(note, type).toContain('`roll` is the measured seed roll, reported and never written')
      expect(note, type).toContain('limit_min/limit_max coordinate (signed degrees in (-180, 180])')
      expect(note, type).toContain('angle = roll + N')
      expect(note, type).toContain('Under detail "changed" a step that carries `captured` stays in `steps`')
    }
    for (const type of ['add_mate', 'update_mate'] as const) {
      expect(ASSEMBLY_MUTATION_CATALOG[type].note, type)
        .toContain('With no angle the hinge\'s zero is the canonical frames\' dihedral, not the seeded pose')
    }
  })

  it('names exactly the flip-less kinds as the ones capture cannot measure', () => {
    // captureMateOrientationPatch returns null exactly for a kind whose params
    // exclude flip, which is the prose claim the capture note makes.
    const captureNothing = MATE_KINDS.filter(kind => !mateParams(kind).includes('flip'))
    for (const type of ['add_mate', 'set_mate_ref'] as const) {
      const note = ASSEMBLY_MUTATION_CATALOG[type].fields.capture.note!
      const listed = /no authored orientation \(([^)]+)\) captures nothing/.exec(note)
      expect(listed, type).not.toBeNull()
      expect(listed![1].split(', '), type).toEqual(captureNothing)
    }
  })
})

// Practice runs tea_cup (F2) and bottle (F4): the per-end tangent magnitude and
// the helix sweep path were both implemented but named on no row an author reads.
describe('practice doc cases: fit_spline magnitude and helix sweep path', () => {
  it('states the per-end magnitude on both fit_spline add rows', () => {
    for (const type of ['add_entity', 'add_entity_with_constraint'] as const) {
      const fields = mutationInfoOf(type).fields
      expect(fields.tangents.note, type).toContain('its length is that end\'s magnitude')
      expect(fields.tangents.note, type).toContain('`tangentScale: false` keeps the authored length')
      expect(fields.tangents.note, type).toContain(FIT_SPLINE_HANDLE_DOF_NOTE)
      expect(fields.tangents.note, type)
        .toContain("dimension the other handle's point by x and y")
      expect(fields.tangentScale.note, type).toContain('false keeps each tangent\'s length')
    }
  })

  it('states the tangent pair table and the spline shared-endpoint rule', () => {
    expect(mutationInfoOf('add_constraint').note).toContain(TANGENT_PAIR_NOTE)
    expect(TANGENT_PAIR_NOTE).toContain('line with a circle, arc, ellipse or spline')
    expect(TANGENT_PAIR_NOTE).toContain('a coincident at the spline\'s start or end')
    expect(TANGENT_PAIR_NOTE).toContain('A line with a spline needs a coincident where they touch')
    expect(TANGENT_PAIR_NOTE).not.toContain('free body form')
  })

  it('names the helix path form and both limits on both pathQuery fields', () => {
    for (const type of ['add_sweep', 'add_sweep_path'] as const) {
      const note = mutationInfoOf(type).fields.pathQuery.note!
      expect(note, type).toContain('`$<helixId>`')
      expect(note, type).toContain('must stand alone')
      expect(note, type).toContain('refused with `multisection`')
    }
  })

  it('points the add_helix row at the sweep path form', () => {
    const note = mutationInfoOf('add_helix').note!
    expect(note).toContain('`$<helixId>` is a valid `pathQuery` on a sweep')
    expect(note).toContain('`add_sweep`')
  })

  it('states the created id order and the bulk threshold on the copy sugar', () => {
    expect(mutationInfoOf('mirror_entities').note).toContain('in source order')
    expect(mutationInfoOf('fillet_corners').note).toContain('in `corners` order')
    expect(mutationInfoOf('pattern_entities').note).toContain('instance by instance in sourceIds order')
    for (const type of ['mirror_entities', 'fillet_corners', 'pattern_entities'] as const) {
      const note = mutationInfoOf(type).note!
      expect(note, type).toContain('up to 200')
      expect(note, type).toContain('`createdCount`')
    }
  })

  it('states what fillet_corners does to a side dimension and the constraint set', () => {
    const note = mutationInfoOf('fillet_corners').note!
    expect(note).toContain('`length` dimension on a trimmed side')
    expect(note).toContain('remaining straight run')
    expect(note).toContain('`replacedConstraints`')
    expect(note).toContain('`radius` dimension')
    expect(note).toContain('stays fully constrained')
  })
})

// The 2026-11-08 practice run had to guess an arc's endpoint keys: both notes
// listed only `center` for an arc, while the solver also takes start and end.
describe('vertex keys named per entity kind', () => {
  const notes = (): Array<[string, string]> => [
    ['add_constraint', mutationInfoOf('add_constraint').note!],
    ['add_entity_with_constraint', mutationInfoOf('add_entity_with_constraint').note!],
  ]

  it('names the arc endpoints and the ellipse axis keys', () => {
    for (const [where, note] of notes()) {
      expect(note, where).toContain('start/end/center on an arc')
      expect(note, where).toContain('center/major1/major2/minor1/minor2 on an ellipse')
    }
  })

  it('names only keys the vertex-key vocabulary accepts', () => {
    // A slash group before " on a" or " on an" is one kind's key list.
    for (const [where, note] of notes()) {
      for (const match of note.matchAll(/([a-z0-9<>/]+) on an? [a-z_]+/g)) {
        for (const key of match[1].split('/')) {
          expect(isVertexPointKey(key.replace('<k>', '1')), `${where}: ${key}`).toBe(true)
        }
      }
    }
  })

  it('names the same keys on a projection source', () => {
    // The bug-1 practice run could not project an arc end although a constraint
    // may name it; the projection note must teach the operand keys, not a short
    // hand list that omits them.
    const info = mutationInfoOf('add_projected_entity')
    for (const note of [info.note!, info.fields.source.note!]) {
      expect(note).toContain('start/end/center on an arc')
      expect(note).toContain('center/major1/major2/minor1/minor2 on an ellipse')
    }
  })
})

// A hole has no operation, so the shared source sentence cannot say "each is an
// extrude, revolve, sweep or wrap with operation add or cut" any more: the hole
// is a cut by definition. Every row that names a pattern or mirror source says
// the hole, and the pick pair says it too.
describe('a hole is a pattern and mirror source', () => {
  const sourceRows = [
    'add_linear_pattern', 'add_circular_pattern', 'add_curve_pattern', 'add_instance_pattern',
    'add_pattern', 'add_mirror',
  ] as const

  it.each(sourceRows)('%s names the hole on source_features', (type) => {
    const note = mutationInfoOf(type).fields.source_features.note!
    expect(note).toContain('or a hole')
    expect(note).toContain('always a cut')
  })

  it.each(['add_linear_pattern', 'add_circular_pattern', 'add_curve_pattern', 'add_instance_pattern', 'add_mirror'] as const)('%s row note names the hole', (type) => {
    expect(mutationInfoOf(type).note).toContain('or a hole')
  })

  it.each(['add_pattern_source', 'add_mirror_source'] as const)('%s names the hole on its sourceFeature field', (type) => {
    expect(mutationInfoOf(type).fields.sourceFeature.note).toContain('or a hole')
  })
})

// The 2026-11-21 practice sweep read "`merge` fuses the copy into it, otherwise
// the copy is a new part" as "an absent flag makes a new part", so it expected
// a second part. Both flags default to true, so the add row and the shared note
// say so.
describe('body mirror flags state their defaults', () => {
  it('names the true default on the keep_original and merge rows', () => {
    const add = mutationInfoOf('add_mirror')
    expect(add.fields.keep_original.note).toContain('defaults to true')
    expect(add.fields.keep_original.note).toContain('false replaces the source in place')
    expect(add.fields.merge.note).toContain('defaults to true')
    expect(add.fields.merge.note).toContain('false makes the copy its own part')
  })

  it('states both defaults and the merge-false part on every row sharing the note', () => {
    for (const type of ['add_mirror', 'set_mirror_field', 'add_mirror_source'] as const) {
      const note = mutationInfoOf(type).note!
      expect(note, type).toContain('`keep_original` and `merge` both default to true')
      expect(note, type).toContain('keeps the source part and fuses the copy into it')
      expect(note, type).toContain('`merge: false` mints the copy as its own part `body_<mirrorId>`')
      expect(note, type).not.toContain('otherwise the copy is a new part')
    }
  })
})

describe('angle value is the displayed corner', () => {
  // The bug-1 practice finding: a headless author typed the 45 degree wall they
  // saw and got the direction-vector supplement, so the solver swung the wall.
  it('says so on add_constraint and set_constraint_value', () => {
    const add = mutationInfoOf('add_constraint').note!
    expect(add).toContain('corner the label shows')
    expect(add).toContain('direction vectors')
    expect(add).toContain('nearest the authored geometry')
    expect(add).toContain('`pos`')
    const set = mutationInfoOf('set_constraint_value').note!
    expect(set).toContain('corner the label shows')
    expect(set).toContain('`supplement`')
    expect(set).toContain('direction-vector angle theta')
    expect(set).toContain('180 - value')
  })
})

describe('add_three_point_arc catalog row', () => {
  it('sits in the sketch family', () => {
    expect(MUTATION_FAMILY.add_three_point_arc).toBe('sketch')
  })

  it('states the CCW storage rule that decides the vertex key at the given start', () => {
    const note = mutationInfoOf('add_three_point_arc').note!
    expect(note).toContain('runs counter-clockwise')
    expect(note).toContain('`start`')
    expect(note).toContain('`end`')
  })

  it('states the rounding, the ref pins and the centre/angle alternative', () => {
    const note = mutationInfoOf('add_three_point_arc').note!
    expect(note).toContain('1e-6')
    expect(note).toContain('1e-5')
    expect(note).toContain('`startRef`')
    expect(note).toContain('`endRef`')
    expect(note).toContain('add_entity kind: arc')
  })

  it('names the vertexKeys field the reply carries', () => {
    const note = mutationInfoOf('add_three_point_arc').note!
    expect(note).toContain('`vertexKeys`')
    expect(note).toContain('"start"')
    expect(note).toContain('"end"')
  })
})

// The Numpy practice run copied `sign: 1` from an example and got its rectangle
// mirrored through the origin, because no note said what the sign measures or
// what leaving it out does. The note is shared by add and set so the two paths
// cannot describe different contracts.
describe('constraint sign note', () => {
  it('states the sign contract on add_constraint and set_constraint_sign', () => {
    for (const [type, field] of [['add_constraint', 'sign'], ['set_constraint_sign', 'sign']] as const) {
      const note = mutationInfoOf(type).fields[field].note
      expect(note, type).toBeTruthy()
      expect(note!, type).toContain('point_distance_x')
      expect(note!, type).toContain('point_distance_y')
      expect(note!, type).toContain('line_distance')
      expect(note!, type).toContain('angle')
      // The axis kinds keep the authored side; line_distance does not.
      expect(note!, type).toContain('absent, the distance is unsigned and the authored side is kept')
      expect(note!, type).toContain('absent means +1')
      expect(note!, type).toContain('absent, the unsigned angle is matched')
      expect(note!, type).toContain('Other kinds ignore it')
    }
  })

  it('says the flip normalizes any signed number to +1 or -1', () => {
    expect(mutationInfoOf('set_constraint_sign').summary)
      .toContain('sets +1 or -1; any negative value is -1, anything else +1')
  })
})

// The 2026-11-08 practice round found three notes that sent a headless client
// down the wrong path: an area query only a viewport click can store, an axis
// split that reads as a refusal, and a selector shape only `select` documented.
describe('practice round 2026-11-08: profile areas, the axis split and the selector shape', () => {
  it('never promises a `?` area query from `select`', () => {
    for (const [where, note] of allNotes()) {
      expect(note, where).not.toContain('area query from `select`')
    }
  })

  it('names the diameter-line split in the add_revolve axis note', () => {
    const note = mutationInfoOf('add_revolve').fields.axis.note!
    expect(note).toContain('diameter line')
    expect(note).toContain('sphere or spheroid')
  })

  it('states the selector shape on the shell, fillet and chamfer notes', () => {
    for (const [type, field] of [
      ['add_shell', 'faces'],
      ['add_fillet', 'edges'],
      ['add_chamfer', 'edges'],
    ] as const) {
      const info = mutationInfoOf(type)
      expect(info.note, type).toContain('{from?, kind, where}')
      expect(info.fields[field].note, type).toContain('{from?, kind, where}')
    }
  })
})

// The tree eye belongs to reference geometry only, so the drive contract names
// that set and sends a body to the body axis. A script that still hides a solid
// gets the named refusal instead of a dead flag in the document.
describe('visibility is reference geometry only', () => {
  it('names the reference set and the body alternative on the row', () => {
    const summary = mutationInfoOf('set_feature_visibility').summary
    expect(summary).toContain('sketch, helix, plane or origin')
    expect(summary).toContain('`set_body_visibility`')
  })

  it('refuses a script step that hides a solid', async () => {
    const doc = {
      version: 1,
      kind: 'part',
      features: [{ id: 'ex1', kind: 'extrude' }],
    } as PartDoc
    const result = await runHeadless({
      doc,
      steps: [{ mutation: { type: 'set_feature_visibility', featureId: 'ex1', visible: false } }],
    })
    const step = result.outcome.steps[0]
    expect(step.ok).toBe(false)
    expect(step.error?.code).toBe('refused')
    expect(step.error?.message).toContain('Only a sketch, helix, plane or the origin')
    expect(result.doc!.features!.find(feature => feature.id === 'ex1')).not.toHaveProperty('visible')
  })
})

// A plane pick is an axis in every field that takes one, so the same sentence
// has to appear wherever a client reads a field's accepted picks. One shared
// constant makes that true; this test keeps a later edit from dropping it off a
// single field.
describe('a plane is an axis in every axis-taking field', () => {
  const CASES = [
    ['add_revolve', 'axis'],
    ['add_circular_pattern', 'axis'],
    ['add_linear_pattern', 'direction_query'],
    ['add_transform', 'rotation_axis'],
    ['add_helix', 'reference'],
  ] as const

  it('states the plane reading on the pick field of each axis-taking row', () => {
    for (const [type, field] of CASES) {
      const note = mutationInfoOf(type).fields[field].note ?? ''
      expect(note, `${type}.${field}`).toContain('A plane is an axis too')
      expect(note, `${type}.${field}`).toContain('`@builtin_plane_top` is Y')
      expect(note, `${type}.${field}`).toContain('a datum plane gives its own normal through its own origin')
    }
  })

  it('says a plane has no radius on the helix reference', () => {
    expect(mutationInfoOf('add_helix').fields.reference.note).toContain('`radius_mode: entered`')
  })
})
