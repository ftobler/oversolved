// The related-row hint is CSS only: jsdom applies no stylesheet, so the sheet
// is the source of truth. A selected row marks what it relates to with the
// token sheet's related fill and label colour, visibly weaker than selected so
// the clicked row still stands out (the Lit study's FeatureRow). No outline in
// either state: the fill alone carries it.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const PART_CSS = readFileSync(join(__dirname, '../Part.css'), 'utf8')

// The declarations of the rule whose selector is exactly `selector`.
function rulePart(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = PART_CSS.match(new RegExp(`(?:^|\\n)[ \\t]*${escaped}[ \\t]*\\{([^}]*)\\}`))
  expect(match, `${selector} rule in pages/Part.css`).not.toBeNull()
  return match![1]
}

describe('relation hint styling', () => {
  it('marks a related feature or part row with the related fill and label', () => {
    const declarations = rulePart('.feature-item.related,\n.part-item.related')
    expect(declarations).toMatch(/background:\s*var\(--related-bg\)/)
    expect(declarations).toMatch(/(?:^|[\s;])color:\s*var\(--related-text\)/)
    expect(declarations).not.toMatch(/\boutline\s*:/)
  })

  it('lets selected win over related by source order, with no companion rule', () => {
    const selected = rulePart('.feature-item.selected,\n.part-item.selected')
    expect(selected).toMatch(/background:\s*var\(--select-bg\)/)
    expect(selected).toMatch(/(?:^|[\s;])color:\s*var\(--text\)/)
    expect(PART_CSS.indexOf('.feature-item.selected,')).toBeGreaterThan(PART_CSS.indexOf('.feature-item.related,'))
    expect(PART_CSS).not.toMatch(/\.selected\.related/)
  })

  it('lets the open edit win over both', () => {
    const editing = rulePart('.feature-item.editing')
    expect(editing).toMatch(/background:\s*var\(--mutation-bg\)/)
    expect(editing).toMatch(/(?:^|[\s;])color:\s*var\(--mutation-text\)/)
    expect(PART_CSS.indexOf('.feature-item.editing {')).toBeGreaterThan(PART_CSS.indexOf('.feature-item.selected,'))
  })
})
