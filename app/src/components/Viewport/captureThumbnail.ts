import * as THREE from 'three'
import { presentFrame } from '@/components/Viewport/msaaPresenter'
import { useSectionStore } from '@/stores/sectionStore'
import { setAoCapturing } from '@/components/Viewport/ambientOcclusion'

// Render the current scene into a small PNG data URL for a document thumbnail.
// Shared by the part Viewport and the AssemblyViewport so both editors capture
// their preview the same way on save. The renderer is briefly downsized to a
// quarter, drawn once, then restored, and the result is capped at MAX_SIZE so
// the stored preview stays small. Returns null when the GL context, scene
// or camera is not ready (e.g. the editor mounted headless in a unit test).
//
// `options.restoreCamera` runs in the cleanup after the renderer is restored
// and before the full-size repaint, so a preview capture that temporarily
// reframed the camera leaves the live view showing the original pose.
// `options.updateStyle: false` keeps an offscreen renderer's canvas style
// untouched while its drawing buffer is resized for the capture.
const MAX_SIZE = 1024

export async function captureThumbnail(
  gl: THREE.WebGLRenderer | null,
  scene: THREE.Scene | null,
  camera: THREE.Camera | null,
  options?: { restoreCamera?: () => void; updateStyle?: boolean },
): Promise<string | null> {
  if (!gl || !scene || !camera) return null

  const originalSize = gl.getSize(new THREE.Vector2())
  // A hidden or not-yet-laid-out viewport has no pixels to read; resizing it to
  // zero first would only make the pixel read fail later.
  if (originalSize.width < 1 || originalSize.height < 1) return null
  const smallWidth = Math.max(1, Math.floor(originalSize.width / 4))
  const smallHeight = Math.max(1, Math.floor(originalSize.height / 4))

  // Yield a tick so any pending React-driven scene update has committed before
  // the one-off render we read the pixels from.
  //
  // The section's plane outline and drag arrow are ordinary scene geometry, so
  // local clipping alone would leave them in a saved preview. The store flag
  // hides the handle, and the tick lets that commit before the capture draw.
  useSectionStore.getState().setCapturing(true)
  setAoCapturing(true)
  await new Promise<void>(resolve => setTimeout(resolve, 0))

  // The resize-down, render and pixel read all touch the LIVE renderer shared
  // with the on-screen Viewport, so a throw here (e.g. a WebGL context loss
  // mid-render) must still restore the original size before it propagates.
  // Otherwise the user is left staring at a permanently quarter-resolution
  // viewport for an incidental thumbnail capture. The original error is
  // rethrown after cleanup; callers (saveDoc) already catch around it.
  let dataUrl: string
  let captured = false
  // A document saved mid-section must not get a cut-open preview. Local
  // clipping is the renderer-wide switch every clipped material obeys, so
  // turning it off for the capture removes both the clip and (because the
  // stencil count of an unclipped closed solid is zero inside) the cap fill,
  // without touching any material or asking the scene to re-render.
  const previousLocalClipping = gl.localClippingEnabled
  // The preview is drawn over nothing: a scene background would fill the
  // transparent capture and defeat the empty-frame check below.
  const previousBackground = scene.background
  const resize = (width: number, height: number): void => {
    if (options?.updateStyle === false) gl.setSize(width, height, false)
    else gl.setSize(width, height)
  }
  try {
    gl.localClippingEnabled = false
    scene.background = null
    resize(smallWidth, smallHeight)
    presentFrame(gl, scene, camera)
    dataUrl = gl.domElement.toDataURL('image/png')
    captured = true
  } finally {
    gl.localClippingEnabled = previousLocalClipping
    scene.background = previousBackground
    useSectionStore.getState().setCapturing(false)
    setAoCapturing(false)
    resize(originalSize.width, originalSize.height)
    // Restore the camera before the repaint so the last frame drawn is the
    // live view, not the thumbnail's framing. Runs on the throw path too.
    options?.restoreCamera?.()
    // A resize clears the drawing buffer, and both viewports draw on demand
    // (frameloop="demand"): without a redraw the quarter-size capture would be
    // the last frame drawn and the viewport would sit blank until the next
    // unrelated change. Only after a capture that succeeded: on the error path
    // the renderer may be gone, and a second render would mask the original
    // failure. Both viewports draw through the same registered presenter, so
    // both take this full-size redraw.
    if (captured) presentFrame(gl, scene, camera)
  }

  const img = new Image()
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve()
    img.onerror = () => reject(new Error('Failed to load image'))
    img.src = dataUrl
  })

  const finalScale = Math.min(MAX_SIZE / img.width, MAX_SIZE / img.height, 1)
  const newWidth = Math.floor(img.width * finalScale)
  const newHeight = Math.floor(img.height * finalScale)

  const canvas = document.createElement('canvas')
  canvas.width = newWidth
  canvas.height = newHeight
  // A zero-sized viewport (hidden or not laid out yet) has nothing to read and
  // getImageData rejects a zero rectangle.
  if (newWidth === 0 || newHeight === 0) return null
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  ctx.drawImage(img, 0, 0, newWidth, newHeight)
  // A capture frame with no geometry at all renders as a fully transparent
  // canvas: the presenter keeps the target's transparent clear while capturing
  // (its on-screen frames are opaque), neither scene carries a background, and
  // both Canvases keep `alpha` on. That transparent clear also keeps the OLD
  // encoded-space blend for translucent overlays in the preview for both
  // editors, so a fill or plane reads darker there than on screen. Storing an
  // empty frame would replace a real thumbnail with an empty tile, so an empty
  // frame is a miss: the caller keeps whatever preview it already had. A
  // context lost between draw and read has no usable pixels either, so the
  // same miss is the right answer.
  let pixels: Uint8ClampedArray
  try {
    pixels = ctx.getImageData(0, 0, newWidth, newHeight).data
  } catch {
    return null
  }
  let hasContent = false
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] !== 0) { hasContent = true; break }
  }
  if (!hasContent) return null
  return canvas.toDataURL('image/png')
}
