import { describe, it, expect } from 'vitest'
import { IdRegistry } from '../IdRegistry'
import { resolvePixelWindowAll } from '../IdResolver'
import { idToRGB } from '../idEncoding'
import { IdPipeline, DEFAULT_WINDOW_SIZE, pickRadiusPx, SKETCH_VERTEX_LAYER_NAME } from '../IdPipeline'
import { IdImage } from './pickCanvasHarness'
import { SKETCH_POINT_DOT_RADIUS_PX } from '@/components/Geometry3D/constants'

/**
 * The pick reach itself, pinned as a number rather than only through behaviour.
 * Every other suite derives its offsets from `pickRadiusPx()` and would follow
 * any retune silently; this one states what the retune is, and guards the shape
 * of the region (a disc, not the square window) and its stability in CSS pixels
 * across device pixel ratios.
 *
 * The reach is the one number every layer catches by, so a change here is a
 * change to how the whole app feels under the cursor.
 */

const RADIUS = pickRadiusPx()

function windowWith(dx: number, dy: number, id: number): { buf: Uint8Array; size: number } {
  // One pixel wider than the default on each side so a mark PAST the reach can
  // still be placed; the disc cutoff is what has to reject it, not the buffer
  // edge.
  const size = DEFAULT_WINDOW_SIZE + 2
  const centre = (size - 1) / 2
  const buf = new Uint8Array(size * size * 4)
  const [r, g, b] = idToRGB(id)
  const i = ((centre + dy) * size + (centre + dx)) * 4
  buf[i] = r
  buf[i + 1] = g
  buf[i + 2] = b
  buf[i + 3] = 255
  return { buf, size }
}

function resolveCss(ratio: number, cssOffset: number) {
  const size = 64
  const image = new IdImage(size, size)
  const p = new IdPipeline({ width: size, height: size, pixelRatio: ratio })
  p.target.markClean()
  const id = p.registry.allocate(SKETCH_VERTEX_LAYER_NAME, 'dot')
  // The cursor sits at device (32.5, 32.5); the mark is a whole CSS offset to
  // its right, rounded onto the device grid the way a projected point is.
  image.mark(32 + Math.round(cssOffset * ratio), 32, id)
  const hit = p.resolveSync(image.renderer(), { x: 32.5, y: 32.5 })
  p.dispose()
  return hit
}

describe('pick reach', () => {
  it('is five CSS pixels', () => {
    expect(DEFAULT_WINDOW_SIZE).toBe(11)
    expect(pickRadiusPx()).toBe(5)
  })

  it('catches a mark five pixels straight out in the window and drops one at six', () => {
    const reg = new IdRegistry()
    const id = reg.allocate(SKETCH_VERTEX_LAYER_NAME, 'dot')
    const geometry = { radiusPx: RADIUS }

    const onRim = windowWith(RADIUS, 0, id)
    expect(resolvePixelWindowAll(onRim.buf, onRim.size, reg, undefined, undefined, geometry))
      .toHaveLength(1)

    const past = windowWith(RADIUS + 1, 0, id)
    expect(resolvePixelWindowAll(past.buf, past.size, reg, undefined, undefined, geometry))
      .toEqual([])
  })

  it('drops a mark on the diagonal at (4, 4), which is 5.66 px out', () => {
    // The window is square because a pixel blit is, but the reach is a disc:
    // a corner of the window must not answer. 4,4 is inside the square and
    // outside the 5 px radius.
    const reg = new IdRegistry()
    const id = reg.allocate(SKETCH_VERTEX_LAYER_NAME, 'dot')
    const diagonal = windowWith(4, 4, id)
    expect(Math.hypot(4, 4)).toBeGreaterThan(RADIUS)
    expect(resolvePixelWindowAll(diagonal.buf, diagonal.size, reg, undefined, undefined, {
      radiusPx: RADIUS,
    })).toEqual([])
  })

  for (const ratio of [1.5, 2]) {
    it(`keeps the reach in CSS pixels at DPR ${ratio}`, () => {
      // 5 CSS px lands at 7.5 and 10 device px; the half step rounds to the
      // device grid, which is exactly what the odd-window rebuild does.
      expect(resolveCss(ratio, RADIUS)?.entityKey).toBe('dot')
      expect(resolveCss(ratio, RADIUS + 1)).toBeNull()
    })
  }

  it('is at least as far as the radius of the sketch point dot', () => {
    // A sketch point marks a single device pixel, so the window IS the dot's
    // whole catch radius. If the reach drops below the dot, the user aims at
    // the part they can see and gets nothing. Equality is the tight case: the
    // rim is exactly on the reach.
    expect(SKETCH_POINT_DOT_RADIUS_PX).toBeLessThanOrEqual(RADIUS)
  })
})
