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
