// The app's 11px and 10px text folded into one 12px small size (the Lit
// study's "Type scale", user 2026-12-05; tokens.css `--text-small`). A 10 or
// 11 coming back would split units, captions, hints and timings across sizes
// again, so these
// guard both the stylesheets and the inline styles of the components. Canvas,
// three.js and drawing-sheet text is not UI type and is not reached here: it
// sets its size through constants and canvas font strings, not `font-size`,
// `fontSize` or a style `font` key.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const SRC = join(__dirname, '../../..')

// A legitimate sub-12 UI size would be listed here with its reason. Empty:
// every 10px and 11px in the tree was small UI text.
const ALLOWED_SMALL: Record<string, string> = {}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (name === 'node_modules' || name === '__tests__') continue
      walk(path, out)
    } else {
      out.push(path)
    }
  }
  return out
}

const files = walk(SRC)

// 10px and 11px, and their rem equivalents at the 16px root.
const CSS_SMALL = /font(?:-size)?\s*:[^;}]*(?:\b1[01]px|\b0?\.6(?:25|875)rem)/
const INLINE_SMALL = /\bfontSize\s*:\s*['"]?1[01](?:px)?['"]?\s*[,}]|\bfont\s*:\s*['"`][^'"`\n]*\b1[01]px/

describe('type scale', () => {
  it('no stylesheet sets a 10px or 11px font size', () => {
    const offenders = files
      .filter(f => f.endsWith('.css'))
      .filter(f => CSS_SMALL.test(readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')))
      .map(f => relative(SRC, f))
      .filter(f => !(f in ALLOWED_SMALL))
    expect(offenders).toEqual([])
  })

  it('no component sets a 10px or 11px inline font size', () => {
    const offenders = files
      .filter(f => /\.tsx?$/.test(f))
      .filter(f => INLINE_SMALL.test(readFileSync(f, 'utf8')))
      .map(f => relative(SRC, f))
      .filter(f => !(f in ALLOWED_SMALL))
    expect(offenders).toEqual([])
  })

  it('the patterns catch what they guard', () => {
    // Without this a typo in a pattern would pass the tree vacuously.
    expect(CSS_SMALL.test('.a { font-size: 11px; }')).toBe(true)
    expect(CSS_SMALL.test('.a { font: 500 10px/1 sans; }')).toBe(true)
    expect(CSS_SMALL.test('.a { font-size: 0.6875rem; }')).toBe(true)
    expect(CSS_SMALL.test('.a { font-size: 12px; padding: 11px; }')).toBe(false)
    expect(INLINE_SMALL.test("style={{ fontSize: 11, color }}")).toBe(true)
    expect(INLINE_SMALL.test("{ font: '10px/1.4 monospace' }")).toBe(true)
    expect(INLINE_SMALL.test("style={{ fontSize: 12 }}")).toBe(false)
  })
})
