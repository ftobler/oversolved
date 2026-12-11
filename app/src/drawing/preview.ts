// A drawing tile's preview from sheet 1's Rust-exported SVG. The preview store
// holds base64 PNG, so the SVG is rasterised once through an offscreen canvas.
// Best-effort like every preview writer: a headless DOM or a failed image load
// is a miss, never a failed save.

export async function drawingPreviewPng(svg: string, maxWidth = 512): Promise<string | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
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
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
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
