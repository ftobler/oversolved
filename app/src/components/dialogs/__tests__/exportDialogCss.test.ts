// jsdom applies no stylesheet, so the export dialog's chrome is pinned against
// its own sheet: the format tabs and the radio groups are the Lit Segmented
// control (a borderless h-md track, the chosen item a lit thumb), and the file
// field leaves its box and face to the dialog shell.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (...parts: string[]) =>
  readFileSync(join(__dirname, ...parts), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const EXPORT = read('../ExportDialog.css')

// The declarations of one exact selector, from every rule that names it (a
// sheet may split a control's paint across a shared rule and its own). An
// exact comma-group match keeps `.export-dialog-tab` from matching
// `.export-dialog-tab:hover`.
function rule(css: string, selector: string): string {
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter(([, selectors]) => selectors.split(',').some(one => one.trim() === selector))
    .map(([, , body]) => body)
    .join('\n')
}

const FILENAME_INPUT = '.export-dialog-filename .export-dialog-filename-input'

// Anything but `none` or `0` draws a box edge; the sheet must not.
const NO_BORDER = /border:\s*(?:none|0)\b/

describe('Export dialog CSS', () => {
  it('draws the format tabs and the radio groups on one borderless track', () => {
    for (const track of ['.export-dialog-tabs', '.export-dialog-choices']) {
      const declarations = rule(EXPORT, track)
      expect(declarations).toMatch(NO_BORDER)
      expect(declarations).toMatch(/border-radius:\s*var\(--radius-control\)/)
      expect(declarations).toMatch(/background:\s*var\(--track\)/)
    }
  })

  it('makes every segment an h-md control at the control radius', () => {
    for (const item of ['.export-dialog-tab', '.export-dialog-choice']) {
      const declarations = rule(EXPORT, item)
      expect(declarations).toMatch(NO_BORDER)
      expect(declarations).toMatch(/height:\s*var\(--h-md\)/)
      expect(declarations).toMatch(/border-radius:\s*var\(--radius-control\)/)
    }
  })

  it('marks the chosen segment with the lit thumb, never an outline', () => {
    for (const chosen of [".export-dialog-tab[aria-selected='true']", '.export-dialog-choice:has(input:checked)']) {
      const declarations = rule(EXPORT, chosen)
      expect(declarations).toMatch(/background:\s*linear-gradient\(var\(--control-top\),\s*var\(--control-bottom\)\)/)
      expect(declarations).toMatch(/box-shadow:\s*var\(--shadow-lit\)/)
      expect(declarations).not.toMatch(/\b(?:border|outline)\s*:/)
    }
  })

  it('keeps the radio native but undrawn', () => {
    // Clipped, not display:none, so the radiogroup keeps its tab stop and its
    // arrow keys.
    const input = rule(EXPORT, '.export-dialog-choice input')
    expect(input).toMatch(/position:\s*absolute/)
    expect(input).toMatch(/opacity:\s*0/)
  })

  it('keeps the note as a filled one-line well with no border', () => {
    const note = rule(EXPORT, '.export-dialog-note')
    expect(note).toMatch(NO_BORDER)
    expect(note).toMatch(/border-radius:\s*var\(--radius-control\)/)
    expect(note).toMatch(/background:/)
  })

  it('leaves the file field box and face to the shell', () => {
    const input = rule(EXPORT, FILENAME_INPUT)
    expect(input).toMatch(/flex:\s*1/)
    expect(input).not.toMatch(/font(?:-family)?\s*:/)
    expect(input).not.toMatch(/--font-mono|--text-mono|monospace/i)
    expect(input).not.toMatch(/\b(?:background|border|border-radius|height|padding)\s*:/)
  })
})
