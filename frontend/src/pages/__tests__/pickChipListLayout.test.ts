// @vitest-environment node
// The chip look is CSS-only, so a DOM test in jsdom cannot see it. Read the one
// sheet that owns the chip (components/sketch/PickChip.css) plus the sheets of
// its hosts: a second scoped copy in the bug report used to bring wrapping back
// even after the part sheet was fixed, and a `font: inherit` on the mate chip
// once overrode the shell's 12px.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(__dirname, '..', '..')

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

function ruleOf(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(stripComments(css))
  if (match === null) throw new Error(`missing rule for ${selector}`)
  return match[1]
}

const CHIP_CSS = readFileSync(join(SRC, 'components/sketch/PickChip.css'), 'utf8')
const HOST_SHEETS = [
  ['Part.css', readFileSync(join(SRC, 'pages/Part.css'), 'utf8')],
  ['BugReportPanel.css', readFileSync(join(SRC, 'components/bugReport/BugReportPanel.css'), 'utf8')],
  ['Assembly.css', readFileSync(join(SRC, 'pages/Assembly.css'), 'utf8')],
] as const
const ASSEMBLY_CSS = HOST_SHEETS[2][1]

describe('pick chip shell', () => {
  it('stacks chips in a non-wrapping column', () => {
    const rule = ruleOf(CHIP_CSS, '.feature-pick-chip')
    expect(rule).toMatch(/flex-direction:\s*column/)
    expect(rule).toMatch(/flex-wrap:\s*nowrap/)
    expect(rule).not.toMatch(/flex-wrap:\s*wrap/)
  })

  it('shows five chips, then scrolls instead of growing the form', () => {
    // The Lit study's PickChip: five chips and their gaps inside the padding.
    const rule = ruleOf(CHIP_CSS, '.feature-pick-chip')
    expect(rule).toMatch(/max-height:\s*calc\(5 \* var\(--pick-chip-h\) \+ 6 \* var\(--pick-chip-gap\)\)/)
    expect(rule).toMatch(/overflow-y:\s*auto/)
  })

  it('is a flat well with no border, one row tall with one chip', () => {
    const rule = ruleOf(CHIP_CSS, '.feature-pick-chip')
    expect(rule).toMatch(/background:\s*var\(--well\)/)
    expect(rule).not.toMatch(/border\s*:/)
    expect(rule).toMatch(/--pick-chip-h:\s*24px/)
    expect(rule).toMatch(/--pick-chip-gap:\s*2px/)
    expect(rule).toMatch(/padding:\s*var\(--pick-chip-gap\)/)
  })

  it('left-aligns chip text and sizes the shell at 12px', () => {
    const rule = ruleOf(CHIP_CSS, '.feature-pick-chip')
    expect(rule).toMatch(/text-align:\s*left/)
    expect(rule).toMatch(/font-size:\s*12px/)
  })

  it('keeps chip item and empty text at 12px', () => {
    expect(ruleOf(CHIP_CSS, '.feature-pick-chip-item-text')).toMatch(/font-size:\s*12px/)
    expect(ruleOf(CHIP_CSS, '.feature-pick-chip-empty-text')).toMatch(/font-size:\s*12px/)
  })

  it('marks the armed slot with the focus ring drawn inside the box, not an orange tint', () => {
    const rule = ruleOf(CHIP_CSS, '.feature-pick-chip.picking')
    expect(rule).toMatch(/outline:\s*var\(--focus-width\) solid var\(--focus-ring\)/)
    expect(rule).toMatch(/outline-offset:\s*calc\(-1 \* var\(--focus-width\)\)/)
    expect(rule).not.toMatch(/background/)
    expect(CHIP_CSS).not.toMatch(/#ff9800/i)
  })

  it('fills a chip pink and its faults with the warn and error chip fills', () => {
    expect(ruleOf(CHIP_CSS, '.feature-pick-chip-item')).toMatch(/background:\s*var\(--mutation\)/)
    expect(ruleOf(CHIP_CSS, '.feature-pick-chip-item.unresolved')).toMatch(/background:\s*var\(--warn-chip\)/)
    expect(ruleOf(CHIP_CSS, '.feature-pick-chip-item.unresolved .feature-pick-chip-item-text'))
      .toMatch(/text-decoration:\s*line-through/)
    expect(ruleOf(CHIP_CSS, '.feature-pick-chip-item.failed')).toMatch(/background:\s*var\(--error-chip\)/)
    expect(ruleOf(CHIP_CSS, '.feature-pick-chip-item.inactive')).toMatch(/opacity:\s*0\.45/)
    // A fault is a fill, not an outline around the chip.
    expect(stripComments(CHIP_CSS)).not.toMatch(/\.feature-pick-chip-item\.[a-z]+\s*\{[^}]*outline/)
  })

  it('draws the drop target as the white insert line, not a cyan border', () => {
    expect(CHIP_CSS).toMatch(/background:\s*var\(--insert-line\)/)
    expect(CHIP_CSS).not.toMatch(/#4fc3f7/i)
  })

  it('sets the base tag in the small type, sentence case', () => {
    const rule = ruleOf(CHIP_CSS, '.feature-pick-chip-item-tag')
    expect(rule).toMatch(/font:\s*var\(--text-small-strong\)/)
    expect(rule).not.toMatch(/text-transform/)
  })

  it.each(HOST_SHEETS)('%s keeps no copy of the chip rules', (_name, css) => {
    expect(stripComments(css)).not.toMatch(/\.feature-pick-(?:chip|clear)[\w-]*[^{}]*\{/)
  })

  it('the mate arm button left-aligns its own text against the UA button rule', () => {
    expect(ruleOf(ASSEMBLY_CSS, '.mate-ref-arm')).toMatch(/text-align:\s*left/)
  })

  it('the mate sheet never sizes chip text', () => {
    // Comments are stripped so prose about font size is not read as a
    // declaration. Scanning from each class token to its block close also
    // catches rules nested in an at-rule, which a flat selector/body pair misses.
    const css = stripComments(ASSEMBLY_CSS)
    const chipRule = /mate-ref-chip|mate-ref-arm/g
    let match: RegExpExecArray | null
    let checked = 0
    while ((match = chipRule.exec(css)) !== null) {
      const close = css.indexOf('}', match.index)
      if (close === -1) continue
      checked += 1
      const declaration = css.slice(match.index, close)
      expect(declaration).not.toMatch(/font-size\s*:/)
      expect(declaration).not.toMatch(/(^|[;{\s])font\s*:/)
    }
    expect(checked).toBeGreaterThan(0)
  })
})
