// Pure transforms for the drawing canvas viewBox. No React and no DOM here, so
// fit, pan, wheel, pinch and resize can be tested together without a browser.

export interface ViewBox {
  x: number
  y: number
  w: number
  h: number
}

export interface ViewSize {
  width: number
  height: number
}

// Client-pixel insets the floating cards cover on either side of the stage.
export interface FitObstruction {
  left: number
  right: number
}

export type Point = readonly [number, number]

export interface PinchInput {
  startViewBox: ViewBox
  paper: readonly [number, number]
  size: ViewSize
  // The svg's top-left in client coordinates; mid points are absolute client
  // pixels, as pointer events report them.
  origin: Point
  startMid: Point
  mid: Point
  startDistance: number
  distance: number
}

const WHEEL_RATE = 0.0015
const MIN_ZOOM_DIVISOR = 20
const MAX_ZOOM_FACTOR = 5
// A free strip narrower than this cannot hold a readable sheet: phone drawers
// and windows narrower than the panes fall back to fitting the whole stage.
export const MIN_FREE_WIDTH = 160

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function validSize(size: ViewSize | null | undefined): size is ViewSize {
  return !!size
    && Number.isFinite(size.width)
    && Number.isFinite(size.height)
    && size.width > 0
    && size.height > 0
}

function zoomWidth(width: number, paper: readonly [number, number]): number {
  return clamp(width, paper[0] / MIN_ZOOM_DIVISOR, paper[0] * MAX_ZOOM_FACTOR)
}

function freeRect(
  size: ViewSize,
  obstruction?: FitObstruction | null,
): { left: number; width: number } {
  const left = obstruction && Number.isFinite(obstruction.left) ? Math.max(0, obstruction.left) : 0
  const right = obstruction && Number.isFinite(obstruction.right) ? Math.max(0, obstruction.right) : 0
  const width = size.width - left - right
  if (width < MIN_FREE_WIDTH || width >= size.width) return { left: 0, width: size.width }
  return { left, width }
}

/**
 * The full paper plus a border margin, widened on whichever axis has slack so
 * the viewBox shares the element's aspect and preserveAspectRatio never
 * letterboxes. With floating-card insets the box still covers the whole
 * element, while the paper is sized and centred inside the free client strip.
 * Without a measured size the paper box keeps its own aspect.
 */
export function fitViewBox(
  paper: readonly [number, number],
  size?: ViewSize | null,
  obstruction?: FitObstruction | null,
): ViewBox {
  const margin = Math.max(10, Math.min(paper[0], paper[1]) * 0.04)
  let w = paper[0] + margin * 2
  let h = paper[1] + margin * 2
  if (validSize(size)) {
    const free = freeRect(size, obstruction)
    const elementAspect = size.width / size.height
    if (free.width === size.width) {
      if (elementAspect > w / h) w = h * elementAspect
      else h = w / elementAspect
      return {
        x: paper[0] / 2 - w / 2,
        y: paper[1] / 2 - h / 2,
        w,
        h,
      }
    }
    // The box must fit the free strip; the element's aspect keeps the viewBox
    // covering the card-covered sides too.
    w = Math.max(w * size.width / free.width, h * elementAspect)
    h = w / elementAspect
    const freeCenter = free.left + free.width / 2
    return {
      x: paper[0] / 2 - (freeCenter / size.width) * w,
      y: paper[1] / 2 - h / 2,
      w,
      h,
    }
  }
  return {
    x: paper[0] / 2 - w / 2,
    y: paper[1] / 2 - h / 2,
    w,
    h,
  }
}

/**
 * Pan the sheet against the gesture's start frame. Measuring against the start
 * frame, not the live CTM, keeps every move on the same pixel budget instead
 * of feeding the viewBox back into its own pointer mapping.
 */
export function panViewBox(
  startViewBox: ViewBox,
  mmPerPx: number,
  startClient: Point,
  client: Point,
): ViewBox {
  return {
    x: startViewBox.x - (client[0] - startClient[0]) * mmPerPx,
    y: startViewBox.y - (client[1] - startClient[1]) * mmPerPx,
    w: startViewBox.w,
    h: startViewBox.h,
  }
}

/** Wheel zoom about a root-space anchor, keeping that point fixed on screen. */
export function wheelViewBox(
  viewBox: ViewBox,
  anchorRoot: Point,
  deltaY: number,
  paper: readonly [number, number],
): ViewBox {
  const factor = Math.exp(deltaY * WHEEL_RATE)
  const width = zoomWidth(viewBox.w * factor, paper)
  const height = width * (viewBox.h / viewBox.w)
  return {
    x: anchorRoot[0] - (anchorRoot[0] - viewBox.x) * (width / viewBox.w),
    y: anchorRoot[1] - (anchorRoot[1] - viewBox.y) * (height / viewBox.h),
    w: width,
    h: height,
  }
}

/**
 * Pinch zoom and translation from the gesture's start frame. The root point
 * that sat under the start midpoint stays under the current midpoint and the
 * distance ratio scales the viewBox. Because the viewBox already shares the
 * element's aspect, the midpoint maps through element pixels with no
 * letterbox offset or first-move jump.
 */
export function pinchViewBox(input: PinchInput): ViewBox {
  const { startViewBox, paper, size, origin, startMid, mid, startDistance, distance } = input
  if (!validSize(size)) return startViewBox
  const width = zoomWidth(startViewBox.w * (Math.max(1, startDistance) / Math.max(1, distance)), paper)
  const height = width * (startViewBox.h / startViewBox.w)
  const startFx = (startMid[0] - origin[0]) / size.width
  const startFy = (startMid[1] - origin[1]) / size.height
  const anchorX = startViewBox.x + startFx * startViewBox.w
  const anchorY = startViewBox.y + startFy * startViewBox.h
  const fx = (mid[0] - origin[0]) / size.width
  const fy = (mid[1] - origin[1]) / size.height
  return {
    x: anchorX - fx * width,
    y: anchorY - fy * height,
    w: width,
    h: height,
  }
}

/**
 * Follow an element resize at the same millimetres per pixel, about the old
 * viewBox centre, so changing the window size never zooms the sheet.
 */
export function resizeViewBox(
  viewBox: ViewBox,
  previousSize: ViewSize,
  nextSize: ViewSize,
): ViewBox {
  if (!validSize(previousSize) || !validSize(nextSize)) return viewBox
  const mmPerPx = viewBox.w / previousSize.width
  const w = mmPerPx * nextSize.width
  const h = mmPerPx * nextSize.height
  const cx = viewBox.x + viewBox.w / 2
  const cy = viewBox.y + viewBox.h / 2
  return { x: cx - w / 2, y: cy - h / 2, w, h }
}
