import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const PART_CSS = readFileSync(join(__dirname, '../Part.css'), 'utf8')
const GLASS_CSS = readFileSync(join(__dirname, '../../components/layout/Glass.css'), 'utf8')

describe('field layout invariant', () => {
  it('gives the field input a min-width floor', () => {
    // The shared field primitives live in Glass.css so dialogs can use them
    // without importing a page stylesheet.
    expect(GLASS_CSS).toMatch(/\.feature-field-input\s*\{[^}]*min-width:/)
    // Part.css no longer owns the rule.
    expect(PART_CSS).not.toMatch(/(?:^|\n)\.feature-field-input\s*\{/)
  })

  it('draws the dense panel controls as neutral h-sm wells', () => {
    // EditPanel density (user, 2026-12-05): every one-line control is h-sm at
    // radius-control-sm, and fields stay neutral; the title and chips carry the
    // open edit.
    const input = /\n\.feature-field-input\s*\{([^}]*)\}/.exec(GLASS_CSS)![1]
    const select = /\n\.feature-field-select\s*\{([^}]*)\}/.exec(PART_CSS)![1]
    for (const part of [input, select]) {
      expect(part).toMatch(/height:\s*var\(--h-sm\)/)
      expect(part).toMatch(/background:\s*var\(--well\)/)
      expect(part).toMatch(/border-radius:\s*var\(--radius-control-sm\)/)
      expect(part).toMatch(/border:\s*none/)
    }
    const tabs = /\n\.feature-field-tabs\s*\{([^}]*)\}/.exec(PART_CSS)![1]
    expect(tabs).toMatch(/height:\s*var\(--h-sm\)/)
    expect(tabs).toMatch(/background:\s*var\(--track\)/)
    expect(/\n\.feature-field-tab\.active\s*\{([^}]*)\}/.exec(PART_CSS)![1]).toMatch(/box-shadow:\s*var\(--shadow-lit\)/)
  })

  it('fills a labelled segmented value row without a left margin', () => {
    // Extrude/revolve Operation and Direction are value rows: the row supplies
    // the label column and both insets, so the track takes the value column and
    // every segment shares it equally.
    const rule = /\n\.feature-field-tabs--value\s*\{([^}]*)\}/.exec(PART_CSS)![1]
    expect(rule).toMatch(/flex:\s*1/)
    // `margin: 0` drops the track's own left offset; the row already insets.
    expect(rule).toMatch(/(?:^|;)\s*margin:\s*0(?:;|$)/)
    expect(rule).not.toMatch(/margin-left/)
    // The chosen segment keeps the one lit finish the standalone strip wears.
    expect(/\n\.feature-field-tab\.active\s*\{([^}]*)\}/.exec(PART_CSS)![1]).toMatch(/box-shadow:\s*var\(--shadow-lit\)/)
  })

  it('does not give a non-stacked field row child flex-basis 100%', () => {
    // Scan every rule: a flex-basis: 100% on a .feature-field-row child is only
    // allowed when the selector names the stacked or wrapping variant.
    const ruleRe = /([^{}]+)\{([^}]*)\}/g
    let m: RegExpExecArray | null
    while ((m = ruleRe.exec(PART_CSS)) !== null) {
      const selector = m[1].trim()
      const part = m[2]
      if (!/flex-basis:\s*100%/.test(part)) continue
      if (!selector.includes('.feature-field-row')) continue

      const allowed =
        selector.includes('--stacked') || selector.includes(':has(> .status-message)')
      expect(allowed, `disallowed flex-basis: 100% in ${selector}`).toBe(true)
    }
  })
})
