// jsdom applies no stylesheet, so the export dialog's chrome is pinned against
// its own sheet: every control is a filled pill with no border, the chosen
// choice carries the shared selection fill, and the keyboard gets a ring where
// an outline used to be. The tokens themselves live in the shared button sheet,
// beside the buttons these pills sit next to.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (...parts: string[]) =>
  readFileSync(join(__dirname, ...parts), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const EXPORT = read('../ExportDialog.css')
const BUTTONS = read('../../shared/buttons.css')

// The declarations of one exact selector, from every rule that names it (a
// sheet may split a control's paint across a shared text rule and its own). An
// exact comma-group match keeps `.export-dialog-tab` from matching
// `.export-dialog-tab:hover`.
function rule(css: string, selector: string): string {
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter(([, selectors]) => selectors.split(',').some(one => one.trim() === selector))
    .map(([, , body]) => body)
    .join('\n')
}

function token(css: string, name: string): string | undefined {
  return new RegExp(`${name}:\\s*([^;]+);`).exec(rule(css, ':root'))?.[1].trim()
}

const FILENAME_INPUT = '.export-dialog-filename .export-dialog-filename-input'

// Anything but `none` or `0` draws a box edge; the sheet must not.
const NO_BORDER = /border:\s*(?:none|0)\b/

describe('Export dialog CSS', () => {
  it('shares the pill radius and the selected fill with the buttons', () => {
    expect(token(BUTTONS, '--app-radius-pill')).toBe('9999px')
    expect(token(BUTTONS, '--selected-fill')).toBe('#1c2b3a')
  })

  it('draws the format tray and its tabs as a bordered-free segmented pill', () => {
    const tray = rule(EXPORT, '.export-dialog-tabs')
    expect(tray).toMatch(NO_BORDER)
    expect(tray).toMatch(/border-radius:\s*var\(--app-radius-pill\)/)
    expect(tray).toMatch(/background:/)

    const tab = rule(EXPORT, '.export-dialog-tab')
    expect(tab).toMatch(NO_BORDER)
    expect(tab).toMatch(/border-radius:\s*var\(--app-radius-pill\)/)

    // The chosen tab is the secondary button's fill, not an outline.
    const chosen = rule(EXPORT, ".export-dialog-tab[aria-selected='true']")
    expect(chosen).toMatch(/background:\s*#333/)
    expect(chosen).not.toMatch(/box-shadow/)
  })

  it('draws the choices as borderless pills marked by the shared selected fill', () => {
    const choice = rule(EXPORT, '.export-dialog-choice')
    expect(choice).toMatch(NO_BORDER)
    expect(choice).toMatch(/border-radius:\s*var\(--app-radius-pill\)/)
    expect(choice).toMatch(/background:\s*#191919/)

    const checked = rule(EXPORT, '.export-dialog-choice:has(input:checked)')
    expect(checked).toMatch(/background:\s*var\(--selected-fill\)/)
    expect(checked).not.toMatch(/\bborder(?:-color|-width|-style)?\s*:/)
  })

  it('keeps the note as a filled pill with no border', () => {
    const note = rule(EXPORT, '.export-dialog-note')
    expect(note).toMatch(NO_BORDER)
    expect(note).toMatch(/background:/)
  })

  it('styles its own file field, since the shell leaves file-like inputs alone', () => {
    const input = rule(EXPORT, FILENAME_INPUT)
    expect(input).toMatch(NO_BORDER)
    expect(input).toMatch(/border-radius:\s*var\(--app-radius-pill\)/)
    expect(input).toMatch(/background:/)
  })

  it('keeps focus visible on every control without drawing a border', () => {
    expect(rule(EXPORT, '.export-dialog-tab:focus-visible')).toMatch(/outline:\s*[^;]*#4fc3f7/)
    expect(rule(EXPORT, '.export-dialog-choice:has(input:focus-visible)')).toMatch(/outline:\s*[^;]*#4fc3f7/)
    expect(rule(EXPORT, `${FILENAME_INPUT}:focus-visible`)).toMatch(/outline:\s*[^;]*#4fc3f7/)
  })
})
