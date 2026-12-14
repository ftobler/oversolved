import { describe, expect, it } from 'vitest'
import {
  fitViewBox,
  MIN_FREE_WIDTH,
  panViewBox,
  pinchViewBox,
  resizeViewBox,
  wheelViewBox,
  type FitObstruction,
  type ViewBox,
  type ViewSize,
} from '@/components/drawing/viewBox'

const PAPER: [number, number] = [420, 297]

function center(vb: ViewBox): [number, number] {
  return [vb.x + vb.w / 2, vb.y + vb.h / 2]
}

describe('drawing viewBox transforms', () => {
  it('pans exactly against the start frame', () => {
    const start: ViewBox = { x: 10, y: -20, w: 400, h: 300 }
    const next = panViewBox(start, 0.5, [100, 200], [140, 180])
    expect(next).toEqual({ x: -10, y: -10, w: 400, h: 300 })
    expect(start).toEqual({ x: 10, y: -20, w: 400, h: 300 })
  })

  it('fits the paper inside an element-aspect box with the margin', () => {
    const margin = Math.max(10, Math.min(PAPER[0], PAPER[1]) * 0.04)
    for (const size of [{ width: 800, height: 600 }, { width: 1600, height: 600 }, { width: 300, height: 900 }]) {
      const box = fitViewBox(PAPER, size)
      expect(box.w / box.h).toBeCloseTo(size.width / size.height, 12)
      expect(box.x).toBeLessThanOrEqual(-margin + 1e-9)
      expect(box.y).toBeLessThanOrEqual(-margin + 1e-9)
      expect(box.x + box.w).toBeGreaterThanOrEqual(PAPER[0] + margin - 1e-9)
      expect(box.y + box.h).toBeGreaterThanOrEqual(PAPER[1] + margin - 1e-9)
      expect(center(box)[0]).toBeCloseTo(PAPER[0] / 2, 12)
      expect(center(box)[1]).toBeCloseTo(PAPER[1] / 2, 12)
    }
    const withoutSize = fitViewBox(PAPER)
    expect(withoutSize.x).toBeCloseTo(-margin, 12)
    expect(withoutSize.y).toBeCloseTo(-margin, 12)
    expect(withoutSize.w).toBeCloseTo(PAPER[0] + margin * 2, 12)
    expect(withoutSize.h).toBeCloseTo(PAPER[1] + margin * 2, 12)
  })

  it('fits the paper inside the free rect between the floating cards', () => {
    const size: ViewSize = { width: 1200, height: 800 }
    const insets: FitObstruction = { left: 292, right: 312 }
    const box = fitViewBox(PAPER, size, insets)
    const scale = size.width / box.w
    expect(scale).toBeCloseTo(size.height / box.h, 12)
    const margin = Math.max(10, Math.min(PAPER[0], PAPER[1]) * 0.04)
    const marginPx = margin * scale
    const leftPx = (0 - box.x) * scale
    const rightPx = (PAPER[0] - box.x) * scale
    const topPx = (0 - box.y) * scale
    const bottomPx = (PAPER[1] - box.y) * scale

    expect(leftPx).toBeGreaterThanOrEqual(insets.left + marginPx - 1e-6)
    expect(rightPx).toBeLessThanOrEqual(size.width - insets.right - marginPx + 1e-6)
    expect(topPx).toBeGreaterThanOrEqual(marginPx - 1e-6)
    expect(bottomPx).toBeLessThanOrEqual(size.height - marginPx + 1e-6)
    const freeCenter = (insets.left + size.width - insets.right) / 2
    expect(Math.abs((leftPx + rightPx) / 2 - freeCenter)).toBeLessThanOrEqual(0.5)
    expect((topPx + bottomPx) / 2).toBeCloseTo(size.height / 2, 9)
  })

  it('keeps today\'s fit with zero insets', () => {
    const size: ViewSize = { width: 800, height: 600 }
    expect(fitViewBox(PAPER, size, { left: 0, right: 0 })).toEqual(fitViewBox(PAPER, size))
    expect(fitViewBox(PAPER, size, null)).toEqual(fitViewBox(PAPER, size))
  })

  it('falls back to the whole stage when the free rect is below the floor', () => {
    const size: ViewSize = { width: 800, height: 600 }
    const whole = fitViewBox(PAPER, size)
    const belowFloor: FitObstruction = {
      left: 400,
      right: size.width - 400 - (MIN_FREE_WIDTH - 1),
    }
    expect(fitViewBox(PAPER, size, belowFloor)).toEqual(whole)
    expect(fitViewBox(PAPER, size, { left: 500, right: 500 })).toEqual(whole)
  })

  it('keeps the point under the cursor fixed through a wheel zoom', () => {
    const size: ViewSize = { width: 800, height: 600 }
    const start = fitViewBox(PAPER, size)
    const anchor: [number, number] = [150, 100]
    const next = wheelViewBox(start, anchor, -120, PAPER)
    expect(next.w).toBeLessThan(start.w)
    expect((anchor[0] - next.x) / next.w).toBeCloseTo((anchor[0] - start.x) / start.w, 12)
    expect((anchor[1] - next.y) / next.h).toBeCloseTo((anchor[1] - start.y) / start.h, 12)

    const out = wheelViewBox(start, anchor, 120, PAPER)
    expect(out.w).toBeGreaterThan(start.w)
    expect((anchor[0] - out.x) / out.w).toBeCloseTo((anchor[0] - start.x) / start.w, 12)
    expect((anchor[1] - out.y) / out.h).toBeCloseTo((anchor[1] - start.y) / start.h, 12)
  })

  it('keeps the pinch midpoint fixed on its first move with no letterbox jump', () => {
    const size: ViewSize = { width: 800, height: 600 }
    const origin: [number, number] = [20, 10]
    const start = fitViewBox(PAPER, size)
    const startMid: [number, number] = [620, 460]
    const solid = pinchViewBox({
      startViewBox: start,
      paper: PAPER,
      size,
      origin,
      startMid,
      mid: startMid,
      startDistance: 100,
      distance: 100,
    })
    expect(solid).toEqual(start)

    const fx = (startMid[0] - origin[0]) / size.width
    const fy = (startMid[1] - origin[1]) / size.height
    const anchorX = start.x + fx * start.w
    const anchorY = start.y + fy * start.h
    const zoomed = pinchViewBox({
      startViewBox: start,
      paper: PAPER,
      size,
      origin,
      startMid,
      mid: startMid,
      startDistance: 100,
      distance: 101,
    })
    expect(zoomed.w).toBeCloseTo(start.w * 100 / 101, 12)
    expect(zoomed.x + fx * zoomed.w).toBeCloseTo(anchorX, 12)
    expect(zoomed.y + fy * zoomed.h).toBeCloseTo(anchorY, 12)
    // A 1 percent pinch shifts the viewBox by the anchor fraction of the width
    // change; a letterbox jump would add an offset on top of that.
    expect(Math.abs(zoomed.x - start.x)).toBeLessThanOrEqual(start.w * (1 / 101) + 1e-9)

    const movedMid: [number, number] = [startMid[0] + 40, startMid[1] - 30]
    const moved = pinchViewBox({
      startViewBox: start,
      paper: PAPER,
      size,
      origin,
      startMid,
      mid: movedMid,
      startDistance: 100,
      distance: 100,
    })
    const movedFx = (movedMid[0] - origin[0]) / size.width
    const movedFy = (movedMid[1] - origin[1]) / size.height
    expect(moved.x + movedFx * moved.w).toBeCloseTo(anchorX, 12)
    expect(moved.y + movedFy * moved.h).toBeCloseTo(anchorY, 12)
  })

  it('keeps millimetres per pixel and the centre across a resize', () => {
    const previousSize: ViewSize = { width: 800, height: 600 }
    const start = fitViewBox(PAPER, previousSize)
    for (const nextSize of [{ width: 1000, height: 400 }, { width: 400, height: 900 }]) {
      const resized = resizeViewBox(start, previousSize, nextSize)
      expect(resized.w / nextSize.width).toBeCloseTo(start.w / previousSize.width, 12)
      expect(resized.h / nextSize.height).toBeCloseTo(start.h / previousSize.height, 12)
      expect(center(resized)[0]).toBeCloseTo(center(start)[0], 12)
      expect(center(resized)[1]).toBeCloseTo(center(start)[1], 12)
      expect(resized.w / resized.h).toBeCloseTo(nextSize.width / nextSize.height, 12)
    }
  })
})
