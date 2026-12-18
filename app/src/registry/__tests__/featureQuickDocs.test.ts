// The quick-doc table is the one text the edit cards and /docs share. These
// pin its coverage over every editor registry and the field budgets the sweep
// cleaned: one-line labels, chip-sized pick placeholders and no long static
// hints left in a schema.
import { describe, it, expect } from 'vitest'
import { EDITOR_SCHEMAS } from '@/components/editors/featureEditorSchemas'
import { QUICK_DOCS, quickDocFor } from '@/registry/featureQuickDocs'
import { MATE_KINDS, MATE_PARAM_LABELS, mateParamLabel } from '@/utils/mateKinds'
import type { EditorFieldDef } from '@/components/editors/widgets/fieldTypes'

const DRAWING_EDIT_KINDS = [
  'sheet', 'base_view', 'projected_view', 'section_view',
  'detail_view', 'note', 'dimension', 'centre_mark',
] as const

const STATIC_HINT_BUDGET = 60
// The chip takes about 260px at 12px; the wrap target's rule line is 45 chars.
const EMPTY_TEXT_BUDGET = 48
const LABEL_BUDGET = 15

function knownQuickDocKinds(): string[] {
  return [
    ...Object.keys(EDITOR_SCHEMAS),
    'sketch', 'plane',
    ...MATE_KINDS,
    ...DRAWING_EDIT_KINDS,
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
      if (field.emptyText.length > EMPTY_TEXT_BUDGET) {
        over.push(`${kind}.${field.key}: "${field.emptyText}" (${field.emptyText.length})`)
      }
    }
    expect(over).toEqual([])
  })

  it('keeps every field label within the label-column budget', () => {
    const over: string[] = []
    for (const { kind, field } of fieldDefs()) {
      if (field.label.length > LABEL_BUDGET) {
        over.push(`${kind}.${field.key}: "${field.label}" (${field.label.length})`)
      }
    }
    for (const label of Object.values(MATE_PARAM_LABELS)) {
      if (label.length > LABEL_BUDGET) over.push(`mate param: "${label}"`)
    }
    for (const kind of MATE_KINDS) {
      for (const param of ['limit_min', 'limit_max'] as const) {
        const label = mateParamLabel(kind, param)
        if (label.length > LABEL_BUDGET) over.push(`mate ${kind}.${param}: "${label}"`)
      }
    }
    expect(over).toEqual([])
  })
})
