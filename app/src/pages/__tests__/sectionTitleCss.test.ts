// Section titles show as they are written, in sentence case (user, 2026-12-23).
// jsdom applies no stylesheet, so the sheets themselves are the source of truth.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const TITLES: Array<[selector: string, sheet: string]> = [
  ['.workspace-entries-title', '../WorkspaceView.css'],
  ['.workspace-entry-group-label', '../WorkspaceView.css'],
  ['.doc-browser-group-title', '../../components/dialogs/AssemblyPartPicker.css'],
  ['.sidebar-section', '../Documents.css'],
]

// The declarations of the rule whose selector is exactly `selector`.
function rule(sheet: string, selector: string): string {
  const css = readFileSync(join(__dirname, sheet), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const match = new RegExp(`(?:^|[},])\\s*\\${selector}\\s*\\{([^}]*)\\}`).exec(css)
  expect(match, `${selector} rule in ${sheet}`).not.toBeNull()
  return match![1]
}

describe('section title CSS', () => {
  it.each(TITLES)('%s is neither capitalised nor spaced out', (selector, sheet) => {
    const declarations = rule(sheet, selector)
    expect(declarations).not.toMatch(/text-transform\s*:/)
    // The wide tracking only made the capitals readable.
    expect(declarations).not.toMatch(/letter-spacing\s*:/)
  })
})
