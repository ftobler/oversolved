// @vitest-environment node
// The drawing edit card is rebuilt on the part editor's shared field rows, so
// Drawing.css keeps no copy of the old field classes and no literal hex colour
// in the panel rules. jsdom applies no stylesheet, so the sheet itself is read
// here in the style of the ui-style-lit geometry tests.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(__dirname, '..', '..')
const DRAWING_CSS = readFileSync(join(SRC, 'pages', 'Drawing.css'), 'utf8')
const GLASS_CSS = readFileSync(join(SRC, 'components', 'layout', 'Glass.css'), 'utf8')

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')
const rulesOf = (css: string) => [...stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(([, selector, declarations]) => ({ selector: selector.trim(), declarations }))

describe('drawing edit panel CSS', () => {
  it('drops every legacy drawing field rule', () => {
    const css = stripComments(DRAWING_CSS)
    expect(css).not.toMatch(/\.drawing-field\b/)
    expect(css).not.toMatch(/\.drawing-(?:scale-row|triple|custom-frame|part-button|readonly)\b/)
  })

  it('uses tokens only in what remains of the panel rules', () => {
    const rules = rulesOf(DRAWING_CSS).filter(({ selector }) =>
      !selector.includes('.drawing-canvas') && !selector.includes('.drawing-status-'))
    expect(rules.length).toBeGreaterThan(0)
    for (const { selector, declarations } of rules) {
      expect(declarations, selector).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    }
  })

  it('gives the multiline note and read-only value their token styles in the shared sheet', () => {
    const shared = stripComments(GLASS_CSS)
    const input = /(?:^|\n)\.feature-field-input\s*\{([^}]*)\}/.exec(shared)
    expect(input, '.feature-field-input rule').not.toBeNull()
    expect(input![1]).toMatch(/background:\s*var\(--well\)/)
    expect(input![1]).toMatch(/border:\s*none/)
    const textarea = /(?:^|\n)\.feature-field-textarea\s*\{([^}]*)\}/.exec(shared)
    expect(textarea, '.feature-field-textarea rule').not.toBeNull()
    expect(textarea![1]).toMatch(/height:\s*auto/)
    expect(textarea![1]).toMatch(/border-radius:\s*var\(--radius-block\)/)
    const value = /(?:^|\n)\.feature-field-value\s*\{([^}]*)\}/.exec(shared)
    expect(value, '.feature-field-value rule').not.toBeNull()
    expect(value![1]).toMatch(/color:\s*var\(--text-2\)/)
    for (const declarations of [input![1], textarea![1], value![1]]) {
      expect(declarations).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    }
  })
})
