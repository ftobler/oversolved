// The boolean editor shows Target then Tools for every operation (Union
// included), with no placeholder text on its empty chips and the toggle worded
// "Keep tools". These checks live outside the widget: the schema is the single
// source of labels, visibility and placeholders.
import { describe, it, expect } from 'vitest'
import { BOOLEAN_SCHEMA } from '@/components/editors/featureEditorSchemas'

type LooseField = {
  type: string
  key: string
  label?: string
  showWhen?: (data: Record<string, unknown>) => boolean
  normalize?: (value: unknown, data: Record<string, unknown>) => unknown
  baseTag?: string
  multi?: boolean
  emptyText?: string
}

const fields = BOOLEAN_SCHEMA.fields as LooseField[]
const pickFields = fields.filter((f) => f.type === 'pick')
const targetField = fields.find((f) => f.key === 'target')
const toolsField = fields.find((f) => f.key === 'tools')
const keepToolsField = fields.find((f) => f.key === 'keep_tools')

const visibleAt = (field: LooseField, operation: string): boolean =>
  field.showWhen?.({ operation } as Record<string, unknown>) ?? true

describe('BOOLEAN_SCHEMA fields', () => {
  it('shows Target then Tools for every operation, with no join list', () => {
    for (const operation of ['union', 'subtract', 'intersect']) {
      const visiblePicks = pickFields
        .filter((field) => visibleAt(field, operation))
        .map((field) => ({ key: field.key, label: field.label }))
      expect(visiblePicks, operation).toEqual([
        { key: 'target', label: 'Target' },
        { key: 'tools', label: 'Tools' },
      ])
    }
    expect(fields.some((field) => field.label === 'Parts to join')).toBe(false)
    expect(fields.some((field) => field.baseTag !== undefined)).toBe(false)
  })

  it('gives the boolean pick fields no empty placeholder text', () => {
    expect(targetField?.emptyText).toBeUndefined()
    expect(toolsField?.emptyText).toBeUndefined()
  })

  it('keeps the stored target and tools shape with no union normalization', () => {
    expect(targetField?.normalize).toBeUndefined()
    expect(toolsField?.normalize).toBeUndefined()
    expect(BOOLEAN_SCHEMA.defaults).toEqual({ operation: 'union', target: '', tools: [] })
  })

  it('labels the toggle Keep tools', () => {
    expect(keepToolsField?.label).toBe('Keep tools')
  })
})
