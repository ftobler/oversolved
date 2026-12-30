// A drawing tile's preview from sheet 1's Rust-exported SVG. The preview store
// holds base64 PNG, so the SVG is rasterised once through an offscreen canvas.
// Best-effort like every preview writer: a headless DOM or a failed image load
// is a miss, never a failed save.
//
// Preview-only dark mapping. The tile sits on the shared `.doc-tile-preview`
// surface, so the export's white page and black ink read wrong there: the page
// rect is dropped, the canvas stays transparent, and the two export inks become
// the dark-surface palette. Exports keep black on white; the editor keeps its
// own theme. The values are literals because SVG and canvas cannot read CSS
// variables; the preview test pins them against tokens.css. Only `fill` and
// `stroke` attribute values are rewritten, never text or path data, and only
// the page rect is dropped: the export emits it as the first child of `<svg>`.

// `--text` in components/shared/tokens.css.
export const DRAWING_PREVIEW_INK = '#e6e6e6'
// `--error-text` in components/shared/tokens.css.
export const DRAWING_PREVIEW_ERROR_INK = '#ff6b5f'

export function drawingPreviewSvg(svg: string): string {
  return svg
    .replace(/^\s*(<svg\b[^>]*>)\s*<rect\b[^>]*?\sfill\s*=\s*(["'])#ffffff\2[^>]*?(?:\/>|>[\s\S]*?<\/rect\s*>)/i, '$1')
    .replace(
      /(?<=\s)(fill|stroke)(\s*=\s*)(["'])(#000000|#d00000)\3/gi,
      (_match, name: string, separator: string, quote: string, hex: string) =>
        `${name}${separator}${quote}${hex.toLowerCase() === '#000000' ? DRAWING_PREVIEW_INK : DRAWING_PREVIEW_ERROR_INK}${quote}`,
    )
}

export async function drawingPreviewPng(svg: string, maxWidth = 512): Promise<string | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null
  const url = URL.createObjectURL(new Blob([drawingPreviewSvg(svg)], { type: 'image/svg+xml' }))
  try {
    const image = await new Promise<HTMLImageElement | null>(resolve => {
      let settled = false
      // A save must never hang on an image the browser stops decoding.
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        resolve(null)
      }, 3000)
      const done = (value: HTMLImageElement | null) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      }
      const img = new Image()
      img.onload = () => done(img)
      img.onerror = () => done(null)
      img.src = url
    })
    if (!image) return null
    const width = Math.min(maxWidth, Math.max(1, image.naturalWidth || maxWidth))
    const height = Math.max(1, Math.round(width * ((image.naturalHeight || width) / (image.naturalWidth || width))))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return null
    context.clearRect(0, 0, width, height)
    context.drawImage(image, 0, 0, width, height)
    const data = canvas.toDataURL('image/png')
    const base64 = data.split(',')[1]
    return base64 && base64.length > 0 ? base64 : null
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(url)
  }
}
