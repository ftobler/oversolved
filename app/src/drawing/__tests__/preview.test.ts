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

  it('removes the page rect regardless of attribute order, quoting, case, or closing form', () => {
    const variants = [
      `<rect fill="#ffffff" x="0" y="0" width="297" height="210"/>`,
      `<rect x="0" y="0" width="297" height="210" fill='#FFFFFF' />`,
      `<rect x="0" y="0" width="297" height="210" fill = "#ffffff"></rect>`,
      `<rect x="0" y="0" width="297" height="210" fill="#ffffff">page</rect>`,
    ]
    for (const variant of variants) {
      const out = drawingPreviewSvg(`<svg>${variant}<line stroke="#000000"/></svg>`)
      expect(out).not.toContain('rect')
      expect(out).toContain('<svg>')
    }
    expect(drawingPreviewSvg('<line stroke="#D00000"/>')).toContain(DRAWING_PREVIEW_ERROR_INK)
    expect(drawingPreviewSvg('<line stroke="#000000FF"/>')).toContain('#000000FF')
  })

  it('keeps a white-filled geometry rect inside a group', () => {
    const svg = '<svg><g><rect x="10" y="10" width="4" height="4" fill="#ffffff"/></g></svg>'
    expect(drawingPreviewSvg(svg)).toContain('<rect x="10" y="10" width="4" height="4" fill="#ffffff"/>')
  })

  it('removes the page rect after leading whitespace and rejects longer white hexes', () => {
    expect(drawingPreviewSvg('\n<svg><rect fill="#ffffff" x="0" y="0" width="297" height="210"/></svg>'))
      .toBe('<svg></svg>')
    expect(drawingPreviewSvg('<svg><rect fill="#ffffffff" x="0" y="0" width="297" height="210"/></svg>'))
      .toContain('<rect fill="#ffffffff"')
  })

  it('rewrites uppercase attribute names and tab or newline separators, keeping stroke-width', () => {
    const out = drawingPreviewSvg(
      '<svg><line FILL="#000000" STROKE="#d00000" stroke-width="0.5"/>'
      + '<line stroke\t=\n"#000000"/></svg>',
    )
    expect(out).toContain(`FILL="${DRAWING_PREVIEW_INK}"`)
    expect(out).toContain(`STROKE="${DRAWING_PREVIEW_ERROR_INK}"`)
    expect(out).toContain('stroke-width="0.5"')
    expect(out).toContain(`stroke\t=\n"${DRAWING_PREVIEW_INK}"`)
    expect(drawingPreviewSvg('<line stroke="#d00000FF"/>')).toContain('stroke="#d00000FF"')
  })

  it('rewrites only fill and stroke attribute values, never text or path data', () => {
    const out = drawingPreviewSvg(
      '<svg><text fill="#000000">#000000</text><path d="M0 0 L10 10 #000000" stroke="#000000"/>'
      + '<line data-fill="#000000" stroke="#d00000"/><line stroke = \'#000000\'/>'
      + '<rect x="0" y="0" width="1" height="1" fill="#d00000"/></svg>',
    )
    expect(out).toContain('>#000000</text>')
    expect(out).toContain('d="M0 0 L10 10 #000000"')
    expect(out).toContain('data-fill="#000000"')
    expect(out).toContain(`stroke = '${DRAWING_PREVIEW_INK}'`)
    expect(out).toContain(`stroke="${DRAWING_PREVIEW_ERROR_INK}"`)
    expect(out).toContain(`fill="${DRAWING_PREVIEW_ERROR_INK}"`)
    expect(count(out, '#000000')).toBe(3)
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

  // A recording getContext('2d') stub, not a rasteriser: no pixel reads, so
  // the assertions check the plumbing (clearRect before drawImage, no white
  // fill, the transformed SVG handed to the image) rather than rendering.
  function stubDom(options: { withContext?: boolean; loads?: boolean; hanging?: boolean; naturalWidth?: number; naturalHeight?: number } = {}) {
    const calls: string[] = []
    let blobSeen: Blob | null = null
    let drawnImage: { naturalWidth: number; naturalHeight: number } | null = null
    const context = {
      fillStyleValue: '',
      set fillStyle(value: string) {
        this.fillStyleValue = value
        calls.push(`fillStyle:${value}`)
      },
      get fillStyle(): string {
        return this.fillStyleValue
      },
      clearRect: (...args: number[]) => { calls.push(`clearRect:${args.join(',')}`) },
      fillRect: (...args: number[]) => { calls.push(`fillRect:${args.join(',')}`) },
      drawImage: (image: { naturalWidth: number; naturalHeight: number }, ...args: number[]) => {
        drawnImage = image
        calls.push(`drawImage:${args.join(',')}`)
      },
    }
    const canvas = {
      width: 0,
      height: 0,
      getContext: (kind: string) => (kind === '2d' && options.withContext !== false ? context : null),
      toDataURL: () => 'data:image/png;base64,QUJD',
    }
    class FakeImage {
      naturalWidth = options.naturalWidth ?? 297
      naturalHeight = options.naturalHeight ?? 210
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_value: string) {
        if (options.hanging) return
        queueMicrotask(() => (options.loads === false ? this.onerror?.() : this.onload?.()))
      }
    }
    vi.stubGlobal('document', { createElement: () => canvas })
    vi.stubGlobal('Image', FakeImage)
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
      blobSeen = blob as Blob
      return 'blob:preview'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    return { calls, canvas, getBlob: () => blobSeen, getDrawnImage: () => drawnImage }
  }

  it('rasterises the remapped SVG on a cleared, never-filled canvas', async () => {
    const dom = stubDom()

    const result = await drawingPreviewPng(EXPORT_SVG, 512)

    expect(result).toBe('QUJD')
    expect(dom.getBlob()).not.toBeNull()
    expect(await (dom.getBlob() as unknown as Blob).text()).toBe(drawingPreviewSvg(EXPORT_SVG))
    expect(dom.calls.indexOf('clearRect:0,0,297,210')).toBeLessThan(dom.calls.indexOf('drawImage:0,0,297,210'))
    expect(dom.calls.some(call => call.startsWith('fillRect'))).toBe(false)
    expect(dom.calls.some(call => call.startsWith('fillStyle'))).toBe(false)
    expect(dom.canvas.width).toBe(297)
    expect(dom.canvas.height).toBe(210)
    expect(dom.getDrawnImage()).toEqual(expect.objectContaining({ naturalWidth: 297, naturalHeight: 210 }))
  })

  it('caps the canvas width at maxWidth and scales the height', async () => {
    const dom = stubDom({ naturalWidth: 1000, naturalHeight: 500 })

    expect(await drawingPreviewPng(EXPORT_SVG, 512)).toBe('QUJD')
    expect(dom.canvas.width).toBe(512)
    expect(dom.canvas.height).toBe(256)
    expect(dom.calls).toContain('clearRect:0,0,512,256')
    expect(dom.calls).toContain('drawImage:0,0,512,256')
  })

  it('returns null when the image hangs past the timeout', async () => {
    vi.useFakeTimers()
    try {
      stubDom({ hanging: true })
      const pending = drawingPreviewPng(EXPORT_SVG)
      await vi.advanceTimersByTimeAsync(3000)
      expect(await pending).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('returns null when the canvas has no 2d context', async () => {
    stubDom({ withContext: false })
    expect(await drawingPreviewPng(EXPORT_SVG)).toBeNull()
  })

  it('returns null when the image fails to load', async () => {
    stubDom({ loads: false })
    expect(await drawingPreviewPng(EXPORT_SVG)).toBeNull()
  })

  it('returns null without a DOM', async () => {
    expect(await drawingPreviewPng(EXPORT_SVG)).toBeNull()
  })
})
