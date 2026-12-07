// jsdom applies no stylesheet, so the picker's chrome is pinned against the
// sheets themselves: the search field must wear the buttons' pill radius, and a
// selected tile must read as a fill alone with keyboard focus still visible.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (...parts: string[]) =>
  readFileSync(join(__dirname, ...parts), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const LOCAL = read('../AssemblyPartPicker.css')
const DOCUMENTS = read('../../../pages/Documents.css')
const BUTTONS = read('../../shared/buttons.css')

// The declarations of one exact selector. The trailing brace requirement keeps
// `.doc-browser-tile` from matching `.doc-browser-tile.selected`.
function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[},])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? ''
}

function token(css: string, name: string): string | undefined {
  return new RegExp(`${name}:\\s*([^;]+);`).exec(rule(css, ':root'))?.[1].trim()
}

describe('tile picker chrome CSS', () => {
  it('takes the pill radius from one token shared with the buttons', () => {
    expect(token(BUTTONS, '--app-radius-pill')).toBe('9999px')
    expect(rule(BUTTONS, '.btn')).toMatch(/border-radius:\s*var\(--app-radius-pill\)/)
  })

  it('gives the search field the same pill radius in the dialog and the library', () => {
    // The dialog repeats the token because the shell's `.dialog-component input`
    // corner would otherwise outrank the base `.search-input` rule.
    expect(rule(LOCAL, '.dialog-component .doc-browser-search .search-input'))
      .toMatch(/border-radius:\s*var\(--app-radius-pill\)/)
    expect(rule(DOCUMENTS, '.search-input')).toMatch(/border-radius:\s*var\(--app-radius-pill\)/)
  })

  it('marks the selected tile with the shared fill and no border', () => {
    expect(token(BUTTONS, '--selected-fill')).toBe('#1c2b3a')
    expect(rule(LOCAL, '.doc-browser-tile.selected')).toMatch(/background:\s*var\(--selected-fill\)/)
    expect(rule(LOCAL, '.doc-browser-tile.selected')).not.toMatch(/\bborder(?:-color|-width|-style)?\s*:/)
    // A bare button would bring the UA border back, so the reset stays, width 0.
    expect(rule(LOCAL, '.doc-browser-tile')).toMatch(/border:\s*(?:0|none)\b/)
    expect(rule(LOCAL, '.doc-browser-tile')).not.toMatch(/\bborder-color\s*:/)
  })

  it('keeps a visible keyboard focus ring once the selection border is gone', () => {
    const focus = rule(LOCAL, '.doc-browser-tile:focus-visible')
    expect(focus).toMatch(/outline:\s*[^;]*#4fc3f7/)
    expect(focus).toMatch(/outline-offset:\s*-?\d+px/)
  })
})
