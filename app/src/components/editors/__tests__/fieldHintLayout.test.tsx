// An inline live hint sits in the input column, clamped to one line with the
// full text in its title. jsdom applies no stylesheet, so the positioning rule
// is read from the sheet and checked to use the shared label-width and gap
// tokens rather than a pixel literal.
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render } from '@testing-library/react'
import { FeatureEditor, type FeatureEditorSchema } from '@/components/editors/FeatureEditor'
import type { PartFeature } from '@/types/cad'

const PART_CSS = readFileSync(join(__dirname, '../../../pages/Part.css'), 'utf8')
const GLASS_CSS = readFileSync(join(__dirname, '../../layout/Glass.css'), 'utf8')

const HINT = 'Pick points or a sketch; empty copies at the origin.'
const HINT_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_test',
  subKey: 'test',
  defaults: {},
  fields: [{ type: 'pick', key: 'targets', label: 'Locations', hint: HINT }],
}
const HINT_FEATURE = { id: 'd1', kind: 'test', label: 'Test', test: {} } as unknown as PartFeature

describe('inline field hint layout', () => {
  it('is an input-column class under its stacked row with the full text in its title', () => {
    render(
      <FeatureEditor
        feature={HINT_FEATURE}
        onMutation={vi.fn()}
        schema={HINT_SCHEMA}
      />,
    )
    const hint = document.querySelector('.feature-field-hint--input') as HTMLElement
    expect(hint).not.toBeNull()
    expect(hint.textContent).toBe(HINT)
    expect(hint.getAttribute('title')).toBe(HINT)
    expect(hint.parentElement?.classList.contains('feature-field-row--stacked')).toBe(true)
  })

  it('derives the input column from the shared label-width and row-gap tokens', () => {
    expect(GLASS_CSS).toMatch(/:root\s*\{[^}]*--feature-field-label-width:\s*96px/)
    expect(GLASS_CSS).toMatch(/:root\s*\{[^}]*--feature-field-row-gap:\s*6px/)
    expect(GLASS_CSS).toMatch(/\.feature-field-label\s*\{[^}]*width:\s*var\(--feature-field-label-width\)/)
    const input = /\.feature-field-hint--input\s*\{([^}]*)\}/.exec(PART_CSS)?.[1]
    expect(input).toBeDefined()
    expect(input).toMatch(/margin-left:\s*calc\(var\(--feature-field-label-width\) \+ var\(--feature-field-row-gap\)\)/)
    expect(input).toMatch(/white-space:\s*nowrap/)
    expect(input).toMatch(/overflow:\s*hidden/)
    expect(input).toMatch(/text-overflow:\s*ellipsis/)
    expect(PART_CSS).not.toMatch(/margin-left:\s*86px/)
  })

  it('lets an action hint shrink its text while keeping its buttons visible', () => {
    const text = /\.feature-field-hint--actions > \.feature-field-hint-text\s*\{([^}]*)\}/.exec(PART_CSS)?.[1]
    expect(text).toBeDefined()
    expect(text).toMatch(/flex:\s*1 1 auto/)
    expect(text).toMatch(/min-width:\s*0/)
    expect(text).toMatch(/overflow:\s*hidden/)
    expect(text).toMatch(/white-space:\s*nowrap/)
    expect(text).toMatch(/text-overflow:\s*ellipsis/)
    expect(PART_CSS).toMatch(/\.feature-field-hint--actions \.feature-field-hint-action\s*\{[^}]*flex:\s*none/)
  })
})
