// @vitest-environment node
// The drawing sheet's dark theme lives in Drawing.css: the interactive SVG
// paints ink as currentColor, so the stylesheet owns the ink and paper colours
// from the shared design tokens while exports stay black on white.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(__dirname, '..', '..')
const DRAWING_CSS = readFileSync(join(SRC, 'pages', 'Drawing.css'), 'utf8')
const TOKENS_CSS = readFileSync(join(SRC, 'components', 'shared', 'tokens.css'), 'utf8')

function cssRuleText(css: string, selector: string): string {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|[\\s,])${escaped}\\s*\\{([^}]*)\\}`).exec(bare)
  expect(match, `${selector} rule`).not.toBeNull()
  return match![1]
}

describe('drawing dark sheet theme', () => {
  it('sets themed ink and paper from shared tokens', () => {
    const visible = cssRuleText(DRAWING_CSS, '.drawing-visible')
    const ink = /(?:^|[;\s])color:\s*var\((--[\w-]+)\)/.exec(visible)
    expect(ink, '.drawing-visible sets color from a variable').not.toBeNull()

    const paper = cssRuleText(DRAWING_CSS, '.drawing-paper')
    const fill = /(?:^|[;\s])fill:\s*var\((--[\w-]+)\)/.exec(paper)
    expect(fill, '.drawing-paper sets fill from a variable').not.toBeNull()

    for (const name of [ink![1], fill![1]]) {
      expect(TOKENS_CSS).toContain(`${name}:`)
    }
    // The user's sheet colour, a token of its own: dialogs keep --surface.
    expect(fill![1]).toBe('--paper')
    expect(TOKENS_CSS).toMatch(/--paper:\s*#16171d;/)
  })
})
