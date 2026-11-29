// @vitest-environment node
// The chip look is CSS-only, so a DOM test in jsdom cannot see it. Read the two
// sheets that own the chip shell plus the mate sheet's button chrome: a second
// scoped copy in the bug report used to bring wrapping back even after
// Part.css was fixed, and a `font: inherit` on the mate chip once overrode the
// shell's 12px.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(__dirname, '..', '..')

function ruleOf(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css)
  if (match === null) throw new Error(`missing rule for ${selector}`)
  return match[1]
}

const SHEETS = [
  ['Part.css', readFileSync(join(SRC, 'pages/Part.css'), 'utf8'), '.feature-pick-chip', '.feature-pick-chip-item-text', '.feature-pick-chip-empty-text'],
  ['BugReportPanel.css', readFileSync(join(SRC, 'components/bugReport/BugReportPanel.css'), 'utf8'), '.bug-report-panel .feature-pick-chip', '.bug-report-panel .feature-pick-chip-item-text', '.bug-report-panel .feature-pick-chip-empty-text'],
] as const

const ASSEMBLY_CSS = readFileSync(join(SRC, 'pages/Assembly.css'), 'utf8')

describe('pick chip shell', () => {
  it.each(SHEETS)('%s stacks chips in a non-wrapping column', (_name, css, selector) => {
    const rule = ruleOf(css, selector)
    expect(rule).toMatch(/flex-direction:\s*column/)
    expect(rule).toMatch(/flex-wrap:\s*nowrap/)
    expect(rule).not.toMatch(/flex-wrap:\s*wrap/)
  })

  it.each(SHEETS)('%s caps the list height so it scrolls instead of growing the form', (_name, css, selector) => {
    const rule = ruleOf(css, selector)
    expect(rule).toMatch(/max-height:\s*150px/)
    expect(rule).toMatch(/overflow-y:\s*auto/)
  })

  it.each(SHEETS)('%s left-aligns chip text and sizes the shell at 12px', (_name, css, selector) => {
    const rule = ruleOf(css, selector)
    expect(rule).toMatch(/text-align:\s*left/)
    expect(rule).toMatch(/font-size:\s*12px/)
  })

  it.each(SHEETS)('%s keeps chip item and empty text at 12px', (_name, css, _shell, itemText, emptyText) => {
    expect(ruleOf(css, itemText)).toMatch(/font-size:\s*12px/)
    expect(ruleOf(css, emptyText)).toMatch(/font-size:\s*12px/)
  })

  it('the mate arm button left-aligns its own text against the UA button rule', () => {
    expect(ruleOf(ASSEMBLY_CSS, '.mate-ref-arm')).toMatch(/text-align:\s*left/)
  })

  it('the mate sheet never sizes chip text', () => {
    // Comments are stripped so prose about font size is not read as a
    // declaration. Scanning from each class token to its block close also
    // catches rules nested in an at-rule, which a flat selector/body pair misses.
    const css = ASSEMBLY_CSS.replace(/\/\*[\s\S]*?\*\//g, '')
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
