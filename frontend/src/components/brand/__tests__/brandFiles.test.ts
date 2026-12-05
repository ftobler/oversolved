// The brand files outside the app (design/brand/os-tile.svg, shown at the top of the
// README) carry their own copy of the OS outline, since an SVG file cannot
// import one. This keeps that copy equal to the one the app draws, so the
// README logo and the header logo cannot drift apart.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { OS_GLYPH_PATH } from '@/components/brand/osGlyphs'

const ROOT = join(__dirname, '..', '..', '..', '..', '..')
const TILE = readFileSync(join(ROOT, 'design', 'brand', 'os-tile.svg'), 'utf8')
const README = readFileSync(join(ROOT, 'README.md'), 'utf8')

describe('brand files', () => {
  it('draws the tile with the app\'s OS outline', () => {
    expect(TILE).toContain(`d="${OS_GLYPH_PATH}"`)
  })

  it('cuts the slash out of the letters rather than painting it', () => {
    expect(TILE).toMatch(/<mask id="os-cut"[\s\S]*fill="#000"[\s\S]*rotate\(-37\.8\)/)
    expect(TILE).toMatch(/fill="#fff" mask="url\(#os-cut\)"/)
  })

  it('is the logo at the top of the README', () => {
    expect(README.split('\n')[0]).toContain('src="design/brand/os-tile.svg"')
  })
})
