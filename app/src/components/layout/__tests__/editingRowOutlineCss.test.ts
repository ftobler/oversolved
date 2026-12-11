// jsdom applies no stylesheet, so the row's outline is read from the rule text.
// The Lit study draws no borders and no focus ring (user, 2026-12-05: in the
// dense tree a ring collided with the next row), so a tree row says selected,
// related or edited with its fill alone. Part.css owns the shared row rules and
// Assembly.css is layered on top in the assembly editor, so both are checked.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const PART_CSS = readFileSync(join(__dirname, '../../../pages/Part.css'), 'utf8')
const ASSEMBLY_CSS = readFileSync(join(__dirname, '../../../pages/Assembly.css'), 'utf8')

// Every rule as selector and declaration text, comments blanked first.
function rules(css: string): Array<{ selector: string; body: string }> {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|\n)([^{}]+)\{([^}]*)\}/g)]
    .map(m => ({ selector: m[1].trim(), body: m[2] }))
}

const ROW_CLASSES = /\.(?:feature-item|part-item|feature-(?:edit|visibility|context|unsuppress)-btn|part-(?:visibility|context)-btn)\b/

describe('tree row outline', () => {
  it('draws no outline on a row or a row button in any state, in either sheet', () => {
    for (const css of [PART_CSS, ASSEMBLY_CSS]) {
      for (const rule of rules(css)) {
        if (!ROW_CLASSES.test(rule.selector)) continue
        // Not even `outline: none`: the browser's focus ring is cleared once
        // for every control in index.css (focusRing.test.ts guards it).
        expect(rule.body, rule.selector).not.toMatch(/(?:^|[;\s])outline\s*:/)
      }
    }
  })
})
