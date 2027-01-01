// jsdom applies no stylesheet, so the card chrome is pinned against the sheets
// themselves: the shell may style only text-like fields, the cards carry no
// border and show the choice as the shared fill, and the shell travels with
// Dialog.tsx rather than with the documents page.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (...parts: string[]) =>
  readFileSync(join(__dirname, ...parts), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const SHELL = read('../Dialog.css')
const DIALOG_TSX = readFileSync(join(__dirname, '../Dialog.tsx'), 'utf8')
const DOCUMENTS = read('../../../pages/Documents.css')
const STEP = read('../StepImportDialog.css')
const EXPORT = read('../ExportDialog.css')
const DXF = read('../DxfLayerDialog.css')
const BUTTONS = read('../../shared/buttons.css')

// Every field type the shell must leave alone: each paints its own native
// control, so a full-width padded box turns it into an unusable slab.
const TEXT_FIELD =
  ".dialog-component input:where(:not([type='radio'], [type='checkbox'], [type='range'], [type='file']))"

// The declarations of one exact selector. The trailing brace requirement keeps
// `.step-import-dialog-card` from matching `.step-import-dialog-card:hover`.
function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[},])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? ''
}

function token(css: string, name: string): string | undefined {
  return new RegExp(`${name}:\\s*([^;]+);`).exec(rule(css, ':root'))?.[1].trim()
}

describe('STEP import cards CSS', () => {
  it('keeps the shell field styling with the dialog and out of the documents page', () => {
    expect(rule(SHELL, TEXT_FIELD)).toMatch(/width:\s*100%/)
    // The unscoped rule is what let a last-loaded page sheet stretch radios.
    expect(rule(DOCUMENTS, '.dialog-component input')).toBe('')
    expect(rule(DOCUMENTS, '.dialog-component input:focus')).toBe('')
  })

  it('gives the shell its own sheet, imported by the shell itself', () => {
    expect(DIALOG_TSX).toMatch(/import '@\/components\/dialogs\/Dialog\.css'/)
  })

  it('drops the radio and checkbox resets the scoped shell made dead', () => {
    expect(STEP).not.toMatch(/width:\s*auto/)
    expect(rule(EXPORT, '.export-dialog-choice input')).not.toMatch(/width:\s*auto/)
    expect(rule(EXPORT, '.export-dialog-choice input')).not.toMatch(/padding:\s*0\b/)
    expect(rule(DXF, '.dxf-layer-dialog-row input')).not.toMatch(/width:\s*auto/)
    expect(rule(DXF, '.dxf-layer-dialog-row input')).not.toMatch(/padding:\s*0\b/)
  })

  it('narrows the dialog to fit the capped portrait row', () => {
    const width = /max-width:\s*(\d+)px/.exec(rule(STEP, '.dialog-component.step-import-dialog'))?.[1]
    expect(width).toBe('560')
    expect(Number(width)).toBeLessThan(720)
  })

  it('draws the cards as a centred row of capped portrait choices', () => {
    const modes = rule(STEP, '.step-import-dialog-modes')
    expect(modes).toMatch(/grid-auto-flow:\s*column/)
    expect(modes).toMatch(/grid-auto-columns:\s*minmax\(0,\s*160px\)/)
    expect(modes).not.toMatch(/grid-auto-columns:\s*[^;]*1fr/)
    expect(modes).toMatch(/justify-content:\s*center/)

    const card = rule(STEP, '.step-import-dialog-card')
    const ratio = /aspect-ratio:\s*(\d+)\s*\/\s*(\d+)/.exec(card)
    expect(ratio).not.toBeNull()
    // CSS aspect-ratio is width / height, so a portrait card has the larger
    // number second.
    expect(Number(ratio![2])).toBeGreaterThan(Number(ratio![1]))
    expect(card).toMatch(/flex-direction:\s*column/)
    expect(card).toMatch(/border:\s*none\b/)
    expect(card).toMatch(/text-align:\s*left/)
    expect(card).toMatch(/background:/)
    expect(card).toMatch(/max-width:\s*160px/)
    expect(card).not.toMatch(/(?:^|;)\s*width:\s*100%/)
    const icon = rule(STEP, '.step-import-dialog-icon')
    const iconSize = /width:\s*(\d+)px/.exec(icon)?.[1]
    expect(iconSize).toBeDefined()
    expect(Number(iconSize)).toBeGreaterThanOrEqual(32)
    expect(Number(iconSize)).toBeLessThanOrEqual(36)
    expect(icon).toMatch(new RegExp(`height:\\s*${iconSize}px`))
  })

  it('marks the chosen card with the shared fill and no border', () => {
    expect(token(BUTTONS, '--selected-fill')).toBe('#1c2b3a')
    const chosen = rule(STEP, '.step-import-dialog-card:has(input:checked)')
    expect(chosen).toMatch(/background:\s*var\(--selected-fill\)/)
    expect(chosen).not.toMatch(/\bborder(?:-color|-width|-style)?\s*:/)
  })

  it('keeps the radio native but undrawn', () => {
    // Clipped, not display:none, so the radiogroup keeps its tab stop and its
    // arrow keys.
    const input = rule(STEP, '.step-import-dialog-input')
    expect(input).toMatch(/position:\s*absolute/)
    expect(input).toMatch(/opacity:\s*0/)
  })

  it('stacks the portrait cards centred to one column on a phone', () => {
    const phone = /@media \(max-width: 600px\)\s*\{([\s\S]*)\}\s*$/.exec(STEP)?.[1] ?? ''
    expect(phone).toMatch(/grid-auto-flow:\s*row/)
    expect(phone).toMatch(/grid-template-columns:\s*1fr/)
    expect(phone).toMatch(/justify-items:\s*center/)
  })
})
