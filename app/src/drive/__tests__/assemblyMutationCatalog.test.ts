// The assembly mutation catalog and its boundary validator. The catalog is the
// wire vocabulary mapped onto ASSEMBLY_OPERATIONS; the validator refuses a typo,
// a missing or wrong value, a duplicate id and an unbound part by name, and
// resolves a mate ref through the same resolver the drive uses.

import { describe, it, expect } from 'vitest'
import type { AssemblyDoc } from '@/types/cad'
import { validateSelector } from '@/kernel/select'
import { ASSEMBLY_OPERATIONS, type AssemblyOperationId } from '@/utils/assemblyOperations'
import { planAssemblyOperation } from '@/testing/assemblyPlanOracle'

import {
  ASSEMBLY_MUTATION_CATALOG,
  ASSEMBLY_MUTATION_FAMILY,
  ASSEMBLY_OPERATION_BY_MUTATION,
  validateAssemblyMutation,
  type AssemblyWireMutation,
} from '../assemblyMutationCatalog'
import { ASSEMBLY_MUTATION_EXAMPLES } from '../assemblyExamples'
import type { DriveMateRef, ResolvedDriveRef } from '../assemblyRefs'

const EMPTY: AssemblyDoc = { kind: 'assembly', features: [] }

function docWithLeft(): AssemblyDoc {
  return {
    kind: 'assembly',
    features: [
      { id: 'inst_left', kind: 'part_instance', instance: {
        handle: 'left', doc_id: 'rail_400', doc_rev: 0, transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 },
      } },
      { id: 'inst_right', kind: 'part_instance', instance: {
        handle: 'right', doc_id: 'panel', doc_rev: 0, transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 },
      } },
      { id: 'm1', kind: 'mate', mate: {
        kind: 'sliding', ref_a: { part: 'left', anchor: 'a' }, ref_b: { part: 'right', anchor: 'b' },
      } },
    ],
  }
}

// A stand-in for the kernel: a selector/query resolves to a deterministic anchor
// id per part, which is all the validator needs to build a stored ref. The
// selector still goes through the real grammar check, so a served example with a
// typo fails here rather than shipping unnoticed.
function stubResolver(ref: DriveMateRef): ResolvedDriveRef {
  if ('anchor' in ref) return { ok: true, ref: { part: ref.part, anchor: ref.anchor } }
  if ('selector' in ref) {
    try {
      validateSelector(ref.selector)
    } catch (e) {
      return { ok: false, code: 'invalid-ref', message: e instanceof Error ? e.message : String(e) }
    }
  }
  return { ok: true, ref: { part: ref.part, anchor: `a_${ref.part}` } }
}

function validate(raw: unknown, doc: AssemblyDoc | null = docWithLeft(), boundPartIds: ReadonlySet<string> | null = new Set(['rail_400', 'panel'])) {
  return validateAssemblyMutation(raw, { doc, boundPartIds, resolveRef: stubResolver })
}

describe('ASSEMBLY_MUTATION_CATALOG', () => {
  it('covers every operation except hidden fold, batch and UI-only actions', () => {
    const expected = (Object.keys(ASSEMBLY_OPERATIONS) as AssemblyOperationId[])
      .filter(id => (
        id !== 'set_part_fixed_oneshot' && id !== 'add_parts' && id !== 'paste_parts' && id !== 'align_part'
      ))
    // The two macros expand in the drive session: add_part_pattern into
    // add_part and add_mate operations, add_step_part into a bound part plus
    // an add_part (or add_parts, split). Neither has an operation of its own.
    expect(Object.keys(ASSEMBLY_MUTATION_CATALOG).sort()).toEqual([...expected, 'add_part_pattern', 'add_step_part'].sort())
    // Every row maps onto a real operation, and the one wire spelling that
    // differs is the structural fixed toggle.
    for (const [type, operation] of Object.entries(ASSEMBLY_OPERATION_BY_MUTATION)) {
      expect(ASSEMBLY_OPERATIONS[operation], type).toBeDefined()
    }
    expect(ASSEMBLY_OPERATION_BY_MUTATION.set_part_fixed).toBe('set_part_fixed_oneshot')
  })

  it('gives every field a JSON type and every object field a note', () => {
    for (const [type, info] of Object.entries(ASSEMBLY_MUTATION_CATALOG)) {
      expect(Object.keys(info.fields).length, type).toBeGreaterThan(0)
      for (const [name, field] of Object.entries(info.fields)) {
        expect(['string', 'number', 'boolean', 'vec3', 'object', 'ref', 'offset']).toContain(field.type)
        if (field.type === 'object' || field.type === 'ref' || field.type === 'vec3' || field.type === 'offset') {
          expect(field.note, `${type}.${name} needs a note`).toBeDefined()
        }
      }
      expect(ASSEMBLY_MUTATION_FAMILY[type as AssemblyWireMutation['type']]).toBeDefined()
    }
  })

  // headlessAssembly's capture runs BEFORE the step writes anything, so the
  // seeds it measures are the ones the step's own solve starts from. That
  // claim (its capture-before-operation comment) only holds while both
  // mate-writing operations leave the seeds unbaked: a bake flag here would
  // make the capture report measure poses the document no longer keeps.
  it('keeps both mate-writing operations unbaked, which the pre-op capture assumes', () => {
    expect(ASSEMBLY_OPERATIONS.add_mate.bake).toBe(false)
    expect(ASSEMBLY_OPERATIONS.set_mate_ref.bake).toBe(false)
  })

  it('maps clear_mate_ref onto its own operation and checks its target', () => {
    expect(validate({ type: 'clear_mate_ref', featureId: 'm1', field: 'ref_b' }))
      .toMatchObject({ ok: true, operation: 'clear_mate_ref', input: { id: 'm1', field: 'ref_b' } })
    expect(validate({ type: 'clear_mate_ref', featureId: 'missing', field: 'ref_b' }))
      .toMatchObject({ ok: false, error: { code: 'unknown-target' } })
    expect(validate({ type: 'clear_mate_ref', featureId: 'm1', field: 'ref_c' }))
      .toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
  })
})

describe('validateAssemblyMutation refusals', () => {
  it('refuses an unknown type with a did-you-mean', () => {
    const result = validate({ type: 'add_mates', featureId: 'm2' })
    expect(result).toMatchObject({ ok: false, error: { code: 'unknown-mutation' } })
    expect(!result.ok && result.error.message).toContain('did you mean "add_mate"')
  })

  it('refuses a missing required field by name', () => {
    const result = validate({ type: 'add_part', part: 'rail_400' })
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    expect(!result.ok && result.error.message).toContain('missing required field "handle"')
  })

  it('refuses the reserved assembly handle', () => {
    const result = validate({ type: 'add_part', handle: '__assembly', part: 'rail_400' })
    expect(!result.ok && result.error.message).toContain('reserved assembly frame')
  })

  it('refuses a duplicate handle', () => {
    const result = validate({ type: 'add_part', handle: 'left', part: 'rail_400' })
    expect(!result.ok && result.error.message).toContain('already names a part instance')
  })

  it('refuses an unbound part and lists the bound ids', () => {
    const result = validate({ type: 'add_part', handle: 'new', part: 'ghost' })
    expect(result).toMatchObject({ ok: false, error: { code: 'unknown-target' } })
    expect(!result.ok && result.error.message).toContain('bound parts: panel, rail_400')
  })

  it('validates a STEP import as a macro against the call\'s file map', () => {
    const ctx = { doc: docWithLeft(), boundPartIds: null, fileIds: new Set(['f1']) }
    const accepted = validateAssemblyMutation({ type: 'add_step_part', handle: 'new', file: 'f1' }, ctx)
    expect(accepted).toMatchObject({ ok: true, macro: 'add_step_part' })

    const missing = validateAssemblyMutation({ type: 'add_step_part', handle: 'new', file: 'ghost' }, ctx)
    expect(missing).toMatchObject({ ok: false, error: { code: 'unknown-target' } })
    expect(!missing.ok && missing.error.message).toContain('available: f1')

    const unnamed = validateAssemblyMutation({ type: 'add_step_part', handle: 'new', file: 'f1', name: '  ' }, ctx)
    expect(unnamed).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    expect(!unnamed.ok && unnamed.error.message).toContain('name must be a non-empty string')
  })

  it('refuses an offset on a sliding mate, listing the params it reads', () => {
    const result = validate({
      type: 'add_mate', featureId: 'm2', kind: 'sliding',
      ref_a: { part: 'left', anchor: 'a' }, ref_b: { part: 'right', anchor: 'b' }, offset: 5,
    })
    expect(!result.ok && result.error.message).toContain('does not read offset')
    expect(!result.ok && result.error.message).toContain('flip, angle')
    expect(!result.ok && result.error.message).toContain('motor')
  })

  it('refuses an expression angle', () => {
    const result = validate({
      type: 'add_mate', featureId: 'm2', kind: 'fixed',
      ref_a: { part: 'left', anchor: 'a' }, ref_b: { part: 'right', anchor: 'b' }, angle: 'a*2',
    })
    expect(!result.ok && result.error.message).toContain('angle must be a finite number')
    expect(!result.ok && result.error.message).toContain('expressions are not supported')
  })

  it('refuses a rotating bound at the open end of the roll coordinate', () => {
    const result = validate({
      type: 'add_mate', featureId: 'm2', kind: 'rotating',
      ref_a: { part: 'left', anchor: 'a' }, ref_b: { part: 'right', anchor: 'b' }, limit_min: -180,
    })
    expect(!result.ok && result.error.message).toContain('(-180, 180]')
  })

  it('refuses an inverted limit pair before it reaches the document', () => {
    const result = validate({
      type: 'add_mate', featureId: 'm2', kind: 'sliding',
      ref_a: { part: 'left', anchor: 'a' }, ref_b: { part: 'right', anchor: 'b' },
      limit_min: 30, limit_max: 10,
    })
    expect(!result.ok && result.error.message).toContain('must not exceed limit_max')
  })

  it('checks an updated bound against the one already stored', () => {
    const doc = docWithLeft()
    doc.features![2].mate = {
      kind: 'sliding',
      ref_a: { part: 'left', anchor: 'a' },
      ref_b: { part: 'right', anchor: 'b' },
      limit_min: 10,
    }
    const result = validate({ type: 'update_mate', featureId: 'm1', limit_max: 5 }, doc)
    expect(!result.ok && result.error.message).toContain('must not exceed limit_max')
  })

  it('accepts an ordered limit pair and a null bound as the documented delete', () => {
    const ordered = validate({
      type: 'add_mate', featureId: 'm2', kind: 'sliding',
      ref_a: { part: 'left', anchor: 'a' }, ref_b: { part: 'right', anchor: 'b' },
      limit_min: 0, limit_max: 20,
    })
    expect(ordered.ok).toBe(true)
    const cleared = validate({ type: 'update_mate', featureId: 'm1', limit_max: null })
    expect(cleared.ok).toBe(true)
    if (!cleared.ok || 'macro' in cleared) throw new Error('unreachable')
    expect(cleared.input).toEqual({ id: 'm1', patch: { limit_max: undefined } })
  })

  it('refuses both refs naming the same instance', () => {
    const result = validate({
      type: 'add_mate', featureId: 'm2', kind: 'fixed',
      ref_a: { part: 'left', anchor: 'a' }, ref_b: { part: 'left', anchor: 'b' },
    })
    expect(!result.ok && result.error.message).toContain('two different parts')
  })

  it('keeps a malformed selector an invalid ref, not a failed match', () => {
    const invalid = (): ResolvedDriveRef => ({
      ok: false,
      code: 'invalid-ref',
      message: 'selector.where.type "plane" is not a valid face surface type',
    })
    const result = validateAssemblyMutation(
      {
        type: 'add_mate', featureId: 'm2', kind: 'fixed',
        ref_a: { part: 'left', selector: { kind: 'face', where: { type: 'plane' } } },
        ref_b: { part: 'right', anchor: 'b' },
      },
      { doc: docWithLeft(), boundPartIds: new Set(['rail_400', 'panel']), resolveRef: invalid },
    )
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid-ref' } })
    expect(!result.ok && result.error.message).toContain('face surface type')
  })

  it('refuses a rotation of length 2', () => {
    const result = validate({ type: 'set_part_rotation', handle: 'left', rotation: [0, 90] })
    expect(!result.ok && result.error.message).toContain('rotation must be [x, y, z]')
  })

  it('refuses a mate parameter edit the kind does not read', () => {
    const result = validate({ type: 'update_mate', featureId: 'm1', offset: 5 })
    expect(!result.ok && result.error.message).toContain('does not read offset')
  })

  it('validates a part rebind and keeps the mate rows untouched', () => {
    const validated = validate({ type: 'set_part_doc', handle: 'left', part: 'panel' })
    expect(validated.ok).toBe(true)
    if (!validated.ok || 'macro' in validated) throw new Error('unreachable')
    expect(validated.operation).toBe('set_part_doc')
    expect(validated.input).toEqual({ handle: 'left', docId: 'panel' })

    const plan = planAssemblyOperation('set_part_doc', validated.input as never, {
      doc: docWithLeft(), transforms: {},
    })!
    expect(plan.doc.features![0].instance!.doc_id).toBe('panel')
    expect(plan.doc.features![2]).toEqual(docWithLeft().features![2])

    const unbound = validate({ type: 'set_part_doc', handle: 'left', part: 'ghost' })
    expect(unbound).toMatchObject({ ok: false, error: { code: 'unknown-target' } })
    expect(!unbound.ok && unbound.error.message).toContain('bound parts: panel, rail_400')

    const empty = validate({ type: 'set_part_doc', handle: 'left', part: '' })
    expect(empty).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    expect(!empty.ok && empty.error.message).toContain('non-empty doc_id')
  })

  it('states that a rebind leaves mate refs to the solver stale rules', () => {
    const note = ASSEMBLY_MUTATION_CATALOG.set_part_doc.note!
    expect(note).toContain('keep their ref rows unchanged')
    expect(note).toContain('anchorByGeomHash')
    expect(note).toContain('anchor descriptor')
    expect(note).toContain('the mate reports stale')
    // The refusal asymmetry: the bound check is the validator's, the cycle
    // check only exists where the assembly id is known.
    expect(note).toContain('shape-only')
    expect(note).toContain('`thrown`')
    expect(note).toContain('self/cycle refusal lives only in the operation layer')
  })

  it('accepts a null parameter as the documented delete', () => {
    const result = validate({ type: 'update_mate', featureId: 'm1', angle: null })
    expect(result.ok).toBe(true)
    if (!result.ok || 'macro' in result) throw new Error('unreachable')
    expect(result.operation).toBe('update_mate')
    expect(result.input).toEqual({ id: 'm1', patch: { angle: undefined } })
  })
})

describe('the catalog examples', () => {
  for (const example of ASSEMBLY_MUTATION_EXAMPLES) {
    it(`validates and applies every step of ${example.name}`, () => {
      const boundPartIds = new Set([
        ...Object.keys(example.parts),
        ...Object.keys(example.assemblies ?? {}),
      ])
      for (const [name, assemblySteps] of Object.entries(example.assemblies ?? {})) {
        let nested: AssemblyDoc = { ...EMPTY, features: [] }
        for (const [index, step] of assemblySteps.entries()) {
          const validated = validateAssemblyMutation(step.mutation, { doc: nested, boundPartIds, resolveRef: stubResolver })
          expect(validated.ok, `${example.name}.${name} step ${index}: ${validated.ok ? '' : validated.error.message}`).toBe(true)
          if (!validated.ok || 'macro' in validated) throw new Error('unreachable')
          const plan = planAssemblyOperation(validated.operation, validated.input as never, { doc: nested, transforms: {} })
          expect(plan).not.toBeNull()
          nested = plan!.doc
        }
      }
      let doc: AssemblyDoc = { ...EMPTY, features: [] }
      for (const [index, step] of example.steps.entries()) {
        const validated = validateAssemblyMutation(step.mutation, { doc, boundPartIds, resolveRef: stubResolver })
        expect(validated.ok, `${example.name} step ${index}: ${validated.ok ? '' : validated.error.message}`).toBe(true)
        if (!validated.ok || 'macro' in validated) throw new Error('unreachable')
        const plan = planAssemblyOperation(validated.operation, validated.input as never, { doc, transforms: {} })
        expect(plan).not.toBeNull()
        doc = plan!.doc
      }
      // The authored refs are the durable triple; no selector was stored.
      expect(JSON.stringify(doc)).not.toContain('selector')
    })
  }
})
