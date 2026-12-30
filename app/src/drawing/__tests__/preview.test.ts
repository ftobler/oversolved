// The drawing tile preview: a pure dark-surface remap of the export SVG, and a
// transparent raster through the offscreen canvas. The export itself stays
// black on white; only the tile preview is inverted.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DRAWING_PREVIEW_ERROR_INK,
  DRAWING_PREVIEW_INK,
  drawingPreviewPng,
  drawingPreviewSvg,
} from '../preview'

const EXPORT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210">
<rect x="0" y="0" width="297" height="210" fill="#ffffff"/>
<g transform="matrix(1 0 0 -1 0 210)">
<line x1="0" y1="0" x2="10" y2="5" fill="none" stroke="#000000" stroke-width="0.5"/>
<text x="0" y="0" transform="translate(5 5) scale(1 -1)" font-size="4.874652" fill="#000000">Bracket</text>
<polygon points="0,0 3,0 1.5,1" fill="#000000" stroke="#000000" stroke-width="0.25"/>
<rect x="10" y="10" width="4" height="4" fill="#000000"/>
<line x1="20" y1="20" x2="30" y2="30" fill="none" stroke="#d00000" stroke-width="0.5"/>
<text x="20" y="20" font-size="4.874652" fill="#d00000">Lost</text>
</g>
</svg>
`

const count = (text: string, needle: string): number => text.split(needle).length - 1

describe('drawingPreviewSvg', () => {
  it('removes the white page rect and keeps geometry rects', () => {
    const out = drawingPreviewSvg(EXPORT_SVG)
    expect(out).not.toContain('#ffffff')
    expect(out).not.toContain('<rect x="0" y="0"')
    expect(out).toContain('<rect x="10" y="10" width="4" height="4"')
  })

  it('maps every export ink to the preview palette and no other colour', () => {
    const out = drawingPreviewSvg(EXPORT_SVG)
    expect(out).not.toContain('#000000')
    expect(out).not.toContain('#d00000')
    expect(count(out, DRAWING_PREVIEW_INK)).toBe(count(EXPORT_SVG, '#000000'))
    expect(count(out, DRAWING_PREVIEW_ERROR_INK)).toBe(count(EXPORT_SVG, '#d00000'))
  })

  it('leaves geometry paths and text unchanged', () => {
    const out = drawingPreviewSvg(EXPORT_SVG)
    expect(out).toContain('x1="0" y1="0" x2="10" y2="5"')
    expect(out).toContain('points="0,0 3,0 1.5,1"')
    expect(out).toContain('>Bracket</text>')
    expect(out).toContain('>Lost</text>')
    expect(out).toContain('<svg xmlns="http://www.w3.org/2000/svg"')
  })

  it('is idempotent on already-remapped input', () => {
    expect(drawingPreviewSvg(drawingPreviewSvg(EXPORT_SVG))).toBe(drawingPreviewSvg(EXPORT_SVG))
  })

  it('removes white rects regardless of attribute order, quoting, case, or closing form', () => {
    const variants = [
      `<rect fill="#ffffff" x="0" y="0" width="297" height="210"/>`,
      `<rect x="0" y="0" width="297" height="210" fill='#FFFFFF' />`,
      `<rect x="0" y="0" width="297" height="210" fill = "#ffffff"></rect>`,
      `<rect x="0" y="0" width="297" height="210" fill="#ffffff">page</rect>`,
    ]
    for (const variant of variants) {
      expect(drawingPreviewSvg(`<svg>${variant}<line stroke="#000000"/></svg>`)).not.toContain('rect')
    }
    expect(drawingPreviewSvg('<line stroke="#D00000"/>')).toContain(DRAWING_PREVIEW_ERROR_INK)
    expect(drawingPreviewSvg('<line stroke="#000000FF"/>')).toContain('#000000FF')
  })

  it('pins the preview ink constants to tokens.css --text and --error-text', () => {
    const css = readFileSync(join(__dirname, '../../components/shared/tokens.css'), 'utf8')
    const token = (name: string): string | undefined => {
      const match = css.match(new RegExp(`(?:^|\\n)\\s*${name}:\\s*(#[0-9a-fA-F]+)`))
      return match?.[1]
    }
    expect(token('--text')).toBe(DRAWING_PREVIEW_INK)
    expect(token('--error-text')).toBe(DRAWING_PREVIEW_ERROR_INK)
  })
})

describe('drawingPreviewPng', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('rasterises the remapped SVG on a cleared, never-filled canvas', async () => {
    // A recording fake, not a rasteriser: the fake image supplies transparent
    // pixels with one light line, so the assertions check the plumbing
    // (clearRect before drawImage, no fill) rather than SVG rendering.
    const calls: string[] = []
    let blobSeen: Blob | null = null
    const imagePixels = new Uint8ClampedArray(297 * 210 * 4)
    for (let x = 10; x < 290; x++) {
      const offset = (105 * 297 + x) * 4
      imagePixels[offset] = 0xe6
      imagePixels[offset + 1] = 0xe6
      imagePixels[offset + 2] = 0xe6
      imagePixels[offset + 3] = 0xff
    }
    class FakeContext {
      private fillStyleValue = ''
      set fillStyle(value: string) {
        this.fillStyleValue = value
        calls.push(`fillStyle:${value}`)
      }
      get fillStyle(): string {
        return this.fillStyleValue
      }
      clearRect(x: number, y: number, w: number, h: number) {
        calls.push(`clearRect:${x},${y},${w},${h}`)
        for (let row = y; row < y + h; row++) {
          for (let col = x; col < x + w; col++) {
            const offset = (row * canvas.width + col) * 4
            canvas.pixels[offset] = 0
            canvas.pixels[offset + 1] = 0
            canvas.pixels[offset + 2] = 0
            canvas.pixels[offset + 3] = 0
          }
        }
      }
      fillRect(x: number, y: number, w: number, h: number) {
        calls.push(`fillRect:${x},${y},${w},${h}`)
      }
      drawImage(image: FakeImage, x: number, y: number, w: number, h: number) {
        calls.push(`drawImage:${x},${y},${w},${h}`)
        for (let row = 0; row < h; row++) {
          for (let col = 0; col < w; col++) {
            const source = ((y + row) * image.naturalWidth + x + col) * 4
            const target = ((y + row) * canvas.width + x + col) * 4
            canvas.pixels[target] = image.pixels[source]
            canvas.pixels[target + 1] = image.pixels[source + 1]
            canvas.pixels[target + 2] = image.pixels[source + 2]
            canvas.pixels[target + 3] = image.pixels[source + 3]
          }
        }
      }
    }
    const canvas = {
      width: 0,
      height: 0,
      pixels: new Uint8ClampedArray(0),
      getContext: () => {
        canvas.pixels = new Uint8ClampedArray(canvas.width * canvas.height * 4)
        return new FakeContext()
      },
      toDataURL: () => 'data:image/png;base64,QUJD',
    }
    class FakeImage {
      naturalWidth = 297
      naturalHeight = 210
      pixels = imagePixels
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_value: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    vi.stubGlobal('document', { createElement: () => canvas })
    vi.stubGlobal('Image', FakeImage)
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
      blobSeen = blob as Blob
      return 'blob:preview'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    const result = await drawingPreviewPng(EXPORT_SVG, 512)

    expect(result).toBe('QUJD')
    expect(blobSeen).not.toBeNull()
    expect(await (blobSeen as unknown as Blob).text()).toBe(drawingPreviewSvg(EXPORT_SVG))
    expect(calls.indexOf('clearRect:0,0,297,210')).toBeLessThan(calls.indexOf('drawImage:0,0,297,210'))
    expect(calls.some(call => call.startsWith('fillRect'))).toBe(false)
    expect(calls.some(call => call.startsWith('fillStyle'))).toBe(false)
    expect(canvas.width).toBe(297)
    expect(canvas.height).toBe(210)
    expect(Array.from(canvas.pixels.slice(0, 4))).toEqual([0, 0, 0, 0])
    const lineOffset = (105 * 297 + 50) * 4
    expect(Array.from(canvas.pixels.slice(lineOffset, lineOffset + 4))).toEqual([0xe6, 0xe6, 0xe6, 0xff])
    expect(canvas.pixels.some((_, index) => index % 4 === 3 && canvas.pixels[index] === 0xff
      && canvas.pixels[index - 3] === 0xff && canvas.pixels[index - 2] === 0xff
      && canvas.pixels[index - 1] === 0xff)).toBe(false)
  })

  it('returns null without a DOM', async () => {
    expect(await drawingPreviewPng(EXPORT_SVG)).toBeNull()
  })
})
