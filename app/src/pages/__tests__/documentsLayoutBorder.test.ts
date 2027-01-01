// The line under the page header belongs to the shared layout shell, so both
// overview pages get it and editors do not. jsdom applies no stylesheet, so
// the sheets are the source of truth.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const DOCUMENTS_CSS = readFileSync(join(__dirname, '../Documents.css'), 'utf8')
const WORKSPACE_VIEW_CSS = readFileSync(
  join(__dirname, '../WorkspaceView.css'),
  'utf8',
)

// The declarations of the first rule whose selector is exactly `selector`.
// Comments are stripped so a selector named in prose cannot match.
function rule(css: string, selector: string): string {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|\\n)[ \\t]*${escaped}[ \\t]*\\{([^}]*)\\}`).exec(stripped)
  expect(match, `${selector} rule`).not.toBeNull()
  return match![1]
}

// The sheet from the narrow media block onward, so a rule extracted from it
// is the narrow one rather than the first match in the sheet.
function mediaSlice(css: string): string {
  const index = css.indexOf('@media (max-width: 768px)')
  expect(index, '@media (max-width: 768px) block').not.toBe(-1)
  return css.slice(index)
}

describe('documents-layout border', () => {
  it('draws the line on the top-level .documents-layout rule', () => {
    expect(rule(DOCUMENTS_CSS, '.documents-layout')).toMatch(
      /border-top:\s*1px solid #2a2a2a;/,
    )
  })

  it('keeps the line out of both .workspace-layout rules', () => {
    const topLevel = rule(WORKSPACE_VIEW_CSS, '.workspace-layout')
    const narrow = rule(mediaSlice(WORKSPACE_VIEW_CSS), '.workspace-layout')
    for (const declarations of [topLevel, narrow]) {
      expect(declarations).not.toMatch(/(?:^|[\s;])border-top\s*:/)
      expect(declarations).not.toMatch(/(?:^|[\s;])border\s*:/)
    }
  })

  it('keeps the narrow .documents-layout rule free of a border override', () => {
    const narrow = rule(mediaSlice(DOCUMENTS_CSS), '.documents-layout')
    expect(narrow).not.toMatch(/(?:^|[\s;])border-top\s*:/)
    expect(narrow).not.toMatch(/(?:^|[\s;])border\s*:/)
  })
})
