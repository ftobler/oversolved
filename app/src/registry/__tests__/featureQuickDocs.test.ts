// The quick-doc table is the one text the edit cards and /docs share. These
// pin its coverage over every editor registry and the field budgets the sweep
// cleaned: one-line labels, chip-sized pick placeholders and no long static
// hints left in a schema.
import { describe, it, expect } from 'vitest'
import { EDITOR_SCHEMAS } from '@/components/editors/featureEditorSchemas'
import { DRAWING_FEATURE_KIND_NAMES } from '@/drawing/viewModel'
import { QUICK_DOCS, quickDocFor } from '@/registry/featureQuickDocs'
import { MATE_KINDS, MATE_PARAM_LABELS, mateParamLabel, mateRefLabel } from '@/utils/mateKinds'
import {
  FIELD_EMPTY_TEXT_BUDGET, FIELD_LABEL_BUDGET, STATIC_HINT_BUDGET,
} from '@/testing/fieldBudgets'
import type { EditorFieldDef } from '@/components/editors/widgets/fieldTypes'

function knownQuickDocKinds(): string[] {
  return [
    ...Object.keys(EDITOR_SCHEMAS),
    'sketch', 'plane',
    ...MATE_KINDS,
    ...Object.keys(DRAWING_FEATURE_KIND_NAMES),
    'part_instance',
  ]
}

function fieldDefs(): { kind: string; field: EditorFieldDef }[] {
  return Object.entries(EDITOR_SCHEMAS).flatMap(([kind, schema]) =>
    schema.fields.map((field) => ({ kind, field })))
}

describe('feature quick docs', () => {
  it('keys every entry by a known feature or editor kind', () => {
    const known = new Set(knownQuickDocKinds())
    const unknown = Object.keys(QUICK_DOCS).filter((kind) => !known.has(kind))
    expect(unknown).toEqual([])
  })

  it('gives every entry a label, summary, steps and non-empty strings', () => {
    for (const [kind, doc] of Object.entries(QUICK_DOCS)) {
      expect(doc.label.trim(), kind).not.toBe('')
      expect(doc.summary.trim(), kind).not.toBe('')
      expect(doc.steps.length, kind).toBeGreaterThan(0)
      for (const step of doc.steps) expect(step.trim(), kind).not.toBe('')
      for (const note of doc.notes ?? []) expect(note.trim(), kind).not.toBe('')
    }
  })

  it('covers every part schema, sketch, plane, mate kind, instance editor and drawing subject', () => {
    const missing = knownQuickDocKinds().filter((kind) => quickDocFor(kind) === undefined)
    expect(missing).toEqual([])
  })

  it('keeps the wrap setup prose in the quick doc', () => {
    expect(QUICK_DOCS.wrap.steps).toContain(
      'Project a circular edge of the target as a point (its centre is on the axis) and dimension the footprint to it.',
    )
    expect(QUICK_DOCS.wrap.notes?.join(' ')).toContain('lengths hold at the footprint\'s centre')
    expect(QUICK_DOCS.instance_pattern.notes?.join(' ')).toContain('no centroid default')
  })

  it('uses the current field labels in the quick-doc prose', () => {
    const prose = JSON.stringify(QUICK_DOCS)
    expect(prose).not.toContain('Height from reference')
    expect(prose).not.toContain('Thread designation')
    expect(prose).not.toContain('Open closed loops with')
    expect(QUICK_DOCS.helix.notes?.join(' ')).toContain('From reference')
    expect(QUICK_DOCS.hole.steps.join(' ')).toContain('pick a Thread and')
    expect(QUICK_DOCS.sheet_metal_start.notes?.join(' ')).toContain('Rips opens closed loops')
  })

  it('words the variable kind as expression in its quick doc', () => {
    expect(QUICK_DOCS.variable.label).toBe('expression')
    expect(JSON.stringify(QUICK_DOCS.variable)).not.toMatch(/\bvariable\b/i)
    expect(QUICK_DOCS.variable.steps[0]).toContain('Add Expression')
  })

  it('mentions K-factor only on Convert, never on the edge flange', () => {
    expect(JSON.stringify(QUICK_DOCS.sheet_edge_flange)).not.toMatch(/K-factor/)
    expect(QUICK_DOCS.sheet_metal_start.notes?.join(' ')).toContain('K-factor')
  })

  it('keeps no static schema hint longer than one line, and no static prose hint on the swept fields', () => {
    const tooLong: string[] = []
    for (const { kind, field } of fieldDefs()) {
      const hint = 'hint' in field ? field.hint : undefined
      if (typeof hint === 'string' && hint.length > STATIC_HINT_BUDGET) {
        tooLong.push(`${kind}.${field.key} (${hint.length})`)
      }
    }
    expect(tooLong).toEqual([])
    for (const [kind, key] of [
      ['wrap', 'sketch'], ['wrap', 'target'], ['mirror', 'source_features'],
      ['linear_pattern', 'source_features'], ['instance_pattern', 'reference'],
      ['sheet_edge_flange', 'edges'], ['sheet_edge_flange', 'length_ref'],
    ]) {
      const field = EDITOR_SCHEMAS[kind].fields.find((entry) => entry.key === key)!
      expect('hint' in field ? field.hint : undefined, `${kind}.${key}`).toBeUndefined()
    }
    // The live instance totals are functions and stay inline.
    for (const kind of ['linear_pattern', 'circular_pattern', 'curve_pattern', 'instance_pattern']) {
      const skip = EDITOR_SCHEMAS[kind].fields.find((entry) => entry.key === 'skip')!
      expect(typeof ('hint' in skip ? skip.hint : undefined), kind).toBe('function')
    }
  })

  it('keeps every pick placeholder within the chip budget', () => {
    const over: string[] = []
    for (const { kind, field } of fieldDefs()) {
      if (field.type !== 'pick' || field.emptyText === undefined) continue
      if (field.emptyText.length > FIELD_EMPTY_TEXT_BUDGET) {
        over.push(`${kind}.${field.key}: "${field.emptyText}" (${field.emptyText.length})`)
      }
    }
    expect(over).toEqual([])
  })

  it('keeps every field label within the label-column budget', () => {
    const over: string[] = []
    for (const { kind, field } of fieldDefs()) {
      if (field.label.length > FIELD_LABEL_BUDGET) {
        over.push(`${kind}.${field.key}: "${field.label}" (${field.label.length})`)
      }
    }
    for (const label of Object.values(MATE_PARAM_LABELS)) {
      if (label.length > FIELD_LABEL_BUDGET) over.push(`mate param: "${label}"`)
    }
    for (const kind of MATE_KINDS) {
      for (const param of ['limit_min', 'limit_max'] as const) {
        const label = mateParamLabel(kind, param)
        if (label.length > FIELD_LABEL_BUDGET) over.push(`mate ${kind}.${param}: "${label}"`)
      }
    }
    expect(over).toEqual([])
  })

  it('keeps the empty mate reference prompt within the chip placeholder budget', () => {
    const prompt = mateRefLabel(undefined)
    expect(prompt).toBe('Pick a reference')
    expect(prompt.length).toBeLessThanOrEqual(FIELD_EMPTY_TEXT_BUDGET)
  })
})
