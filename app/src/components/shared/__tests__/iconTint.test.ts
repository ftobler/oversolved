// Icons are tinted by currentColor through <Icon>'s mask (design/ui-style-lit
// RECONCILE.md, "Icon tint"), not by filter chains on black <img>s. A filter
// coming back would mean an icon that no longer follows the text beside it, so
// these guard both halves: no stylesheet or inline style inverts anything, and
// every generated SVG stays single ink, which a mask needs (a second drawn
// colour would turn into the same tint and vanish).
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const SRC = join(__dirname, '../../..')
const ICONS = join(SRC, 'assets/icons')

// A legitimate non-icon invert would be listed here with its reason. Empty:
// every invert in the tree was an icon tint.
const ALLOWED_INVERT: Record<string, string> = {}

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

describe('icon tint', () => {
  it('no stylesheet tints with a filter invert', () => {
    const offenders = files
      .filter(f => f.endsWith('.css'))
      .flatMap(f => {
        const css = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
        return /filter\s*:[^;}]*invert\(/.test(css) ? [relative(SRC, f)] : []
      })
      .filter(f => !(f in ALLOWED_INVERT))
    expect(offenders).toEqual([])
  })

  it('no component sets an inline filter invert', () => {
    // Three.js `.invert()` calls are matrix and quaternion maths, not CSS;
    // only a CSS function inside a string literal is a tint.
    const offenders = files
      .filter(f => /\.tsx?$/.test(f))
      .filter(f => /['"`][^'"`\n]*\binvert\(/.test(readFileSync(f, 'utf8')))
      .map(f => relative(SRC, f))
      .filter(f => !(f in ALLOWED_INVERT))
    expect(offenders).toEqual([])
  })

  it('every generated icon is drawn in one ink', () => {
    const multi = readdirSync(ICONS)
      .filter(name => name.endsWith('.svg'))
      .filter(name => {
        const svg = readFileSync(join(ICONS, name), 'utf8')
        const inks = new Set(
          [...svg.matchAll(/(?:fill|stroke)="([^"]+)"/g)]
            .map(m => m[1])
            .filter(v => v !== 'none'),
        )
        return [...inks].some(ink => ink !== 'rgb(0%, 0%, 0%)')
      })
    expect(multi).toEqual([])
  })
})
