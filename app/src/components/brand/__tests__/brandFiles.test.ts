// The brand files outside the app (design/brand/os-logo-black.svg and its white twin,
// shown at the top of the README) carry their own copy of the OS outline, since an SVG
// file cannot import one. This keeps that copy equal to the one the app draws, so the
// README logo and the header logo cannot drift apart.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { OS_GLYPH_PATH, OS_VIEWBOX } from '@/components/brand/osGlyphs'

const ROOT = join(__dirname, '..', '..', '..', '..', '..')
const BRAND = join(ROOT, 'design', 'brand')
const [VIEW_X, VIEW_Y, VIEW_W, VIEW_H] = OS_VIEWBOX.split(' ')

interface LogoFile {
  name: string
  page: string
  ink: string
  text: string
}

const LOGOS: LogoFile[] = [
  { name: 'os-logo-black.svg', page: 'light page', ink: '#000000' },
  { name: 'os-logo-white.svg', page: 'dark page', ink: '#FFFFFF' },
].map((logo) => ({ ...logo, text: readFileSync(join(BRAND, logo.name), 'utf8') }))

const README = readFileSync(join(ROOT, 'README.md'), 'utf8')
const BRAND_README = readFileSync(join(BRAND, 'README.md'), 'utf8')

type Point = readonly [number, number]

/** The title block's copy of the mark (drawing-core fills plain polygons, so its
 *  outlines are flattened and the slash is already cut out). */
const SHEET_MARK = JSON.parse(
  readFileSync(join(ROOT, 'drawing-core', 'src', 'os_mark.json'), 'utf8'),
) as Point[][]

/** The outline of `OS_GLYPH_PATH` (absolute M, L, Q and Z), curves in fine steps. */
function flattenedGlyphs(): Point[][] {
  const outlines: Point[][] = []
  for (const [, command, args] of OS_GLYPH_PATH.matchAll(/([MLQ])([^MLQZ]*)/g)) {
    const n = args.trim().split(/[ ,]+/).map(Number)
    if (command === 'M') outlines.push([])
    const outline = outlines[outlines.length - 1]
    if (command !== 'Q') {
      outline.push([n[0], n[1]])
      continue
    }
    const [x, y] = outline[outline.length - 1]
    for (let step = 1; step <= 32; step++) {
      const t = step / 32
      const [a, b, c] = [(1 - t) ** 2, 2 * t * (1 - t), t * t]
      outline.push([a * x + b * n[0] + c * n[2], a * y + b * n[1] + c * n[3]])
    }
  }
  return outlines
}

/** Even-odd containment, and how close the nearest edge is. */
function probe(outlines: Point[][], [x, y]: Point): { inside: boolean, edge: number } {
  let inside = false
  let edge = Infinity
  for (const outline of outlines) {
    outline.forEach(([x1, y1], index) => {
      const [x2, y2] = outline[(index + 1) % outline.length]
      if ((y1 > y) !== (y2 > y) && x < x1 + ((y - y1) * (x2 - x1)) / (y2 - y1)) inside = !inside
      const [dx, dy] = [x2 - x1, y2 - y1]
      const length = dx * dx + dy * dy
      const t = length === 0 ? 0 : Math.min(1, Math.max(0, ((x - x1) * dx + (y - y1) * dy) / length))
      edge = Math.min(edge, Math.hypot(x - x1 - t * dx, y - y1 - t * dy))
    })
  }
  return { inside, edge }
}

/** Reads one attribute out of a start tag, so the assertions do not pin the order
 *  the attributes are written in. */
function attr(tag: string, name: string): string | undefined {
  return tag.match(new RegExp(`${name}="([^"]*)"`))?.[1]
}

/** The os-cut mask block, or '' when the file has none; an empty string fails every
 *  assertion made against it. */
function maskBlock(text: string): string {
  return text.match(/<mask id="os-cut"[\s\S]*?<\/mask>/)?.[0] ?? ''
}

describe('brand files', () => {
  it("draws the same mark in a drawing's title block", () => {
    const glyphs = flattenedGlyphs()
    const turn = (-37.8 * Math.PI) / 180
    const wrong: Point[] = []
    let inked = 0
    for (let x = Number(VIEW_X); x <= Number(VIEW_X) + Number(VIEW_W); x += 1.3) {
      for (let y = Number(VIEW_Y); y <= Number(VIEW_Y) + Number(VIEW_H); y += 1.3) {
        const letters = probe(glyphs, [x, y])
        const across = Math.abs(-Math.sin(turn) * (x - 100) + Math.cos(turn) * (y - 100))
        // The curves are flattened to 0.1 units, so an edge may sit that far off.
        if (letters.edge < 0.15 || Math.abs(across - 4) < 0.15) continue
        const ink = letters.inside && across > 4
        if (ink) inked++
        if (probe(SHEET_MARK, [x, y]).inside !== ink) wrong.push([x, y])
      }
    }
    expect(inked).toBeGreaterThan(1000)
    expect(wrong).toEqual([])
    const placed = readFileSync(join(ROOT, 'drawing-core', 'src', 'title_block.rs'), 'utf8')
    const box = placed.match(/const MARK_BOX: \[f64; 4\] = \[([^\]]*)\]/)?.[1]
    expect(box?.split(',').map(Number)).toEqual(OS_VIEWBOX.split(' ').map(Number))
  })

  for (const { name, page, ink, text } of LOGOS) {
    const svgTag = text.match(/<svg[^>]*>/)?.[0] ?? ''
    const rectTag = text.match(/<rect[^>]*mask="url\(#os-cut\)"[^>]*>/)?.[0] ?? ''

    it(`draws ${name} as a closed SVG with the app's OS outline`, () => {
      // An unterminated root is not an image at all: a viewer shows nothing and no
      // geometry assertion below can notice.
      expect(text.trimStart()).toMatch(/^<svg [^>]*>/)
      expect(text.trimEnd()).toMatch(/<\/svg>$/)
      expect(maskBlock(text)).toContain(`fill="#fff" d="${OS_GLYPH_PATH}"`)
    })

    it(`cuts the slash out of the letters of ${name} rather than painting it`, () => {
      const block = maskBlock(text)
      // Inside the mask: the white letters first, then the black slash that removes
      // the strip they are painted through.
      expect(block.indexOf('fill="#fff"')).toBeGreaterThanOrEqual(0)
      expect(block.indexOf('fill="#000"')).toBeGreaterThan(block.indexOf('fill="#fff"'))
      expect(block).toMatch(/transform="translate\(100,100\) rotate\(-37\.8\)"/)
      // The slash is black only inside the mask; painting it on the page is the bug.
      expect(text.replace(block, '')).not.toContain('fill="#000"')
    })

    it(`draws ${name} bare, on the glyphs' own box, for a ${page}`, () => {
      // No tile: a rounded rect behind the letters is exactly what the tile was.
      expect(text).not.toMatch(/<rect[^>]*rx=/)
      expect(attr(svgTag, 'viewBox')).toBe(OS_VIEWBOX)
      // The intrinsic size follows the box, so a renderer that honours it cannot
      // letterbox the logo.
      expect([attr(svgTag, 'width'), attr(svgTag, 'height')]).toEqual([VIEW_W, VIEW_H])
      // The mask region and the painted rect both cover the whole box: a shorter one
      // clips the letters.
      const maskTag = maskBlock(text).match(/<mask[^>]*>/)?.[0] ?? ''
      expect(attr(maskTag, 'maskUnits')).toBe('userSpaceOnUse')
      expect([attr(maskTag, 'x'), attr(maskTag, 'y'), attr(maskTag, 'width'), attr(maskTag, 'height')])
        .toEqual([VIEW_X, VIEW_Y, VIEW_W, VIEW_H])
      expect([attr(rectTag, 'x'), attr(rectTag, 'y'), attr(rectTag, 'width'), attr(rectTag, 'height')])
        .toEqual([VIEW_X, VIEW_Y, VIEW_W, VIEW_H])
    })

    it(`paints ${name} in one ink, ${ink}`, () => {
      expect(rectTag).not.toBe('')
      expect(attr(rectTag, 'fill')).toBe(ink)
    })
  }

  it('is the logo at the top of the README, switched by colour scheme', () => {
    expect(README.trimStart().startsWith('<p align="center">')).toBe(true)
    // Two parts means the title still sits below the logo block; one part would make
    // every assertion here read the whole README and pass anyway.
    const parts = README.split('\n# Oversolved')
    expect(parts.length, 'the README title moved out from below the logo block').toBe(2)
    expect(parts[0]).toContain('<picture>')
    expect(parts[0]).toContain('media="(prefers-color-scheme: dark)"')
    expect(parts[0]).toContain('srcset="design/brand/os-logo-white.svg"')
    expect(parts[0]).toContain('src="design/brand/os-logo-black.svg"')
    expect(README).not.toContain('os-tile')
  })

  it('is named by the brand folder it lives in', () => {
    for (const { name } of LOGOS) expect(BRAND_README).toContain(name)
    expect(BRAND_README).not.toContain('os-tile')
  })
})
