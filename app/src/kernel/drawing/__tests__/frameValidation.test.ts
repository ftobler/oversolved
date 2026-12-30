// A frame the helper cannot form a gp_Ax2 from is refused before any build:
// a non-unit direction silently scales or rotates the view, and a non-finite
// value would otherwise surface as an OCC exception much later.

import { describe, expect, it } from 'vitest'
import { projectViews, validateProjectionRequest } from '../projectViews'
import type { ViewFrame } from '../types'

const FRONT: ViewFrame = { origin: [0, 0, 0], dir: [0, 0, -1], x_dir: [1, 0, 0] }

describe('projection frame validation', () => {
  it('accepts the named frames', () => {
    expect(() => validateProjectionRequest([FRONT], 1)).not.toThrow()
    expect(() => validateProjectionRequest([FRONT], 25.4)).not.toThrow()
  })

  it('refuses a dir that is not unit length', () => {
    expect(() => validateProjectionRequest([{ ...FRONT, dir: [0, 0, -2] }], 1))
      .toThrow(/frame 0 dir is not unit length/)
  })

  it('refuses a zero dir', () => {
    expect(() => validateProjectionRequest([{ ...FRONT, dir: [0, 0, 0] }], 1))
      .toThrow(/frame 0 dir is not unit length/)
  })

  it('refuses a non-finite direction', () => {
    expect(() => validateProjectionRequest([{ ...FRONT, dir: [0, 0, Number.NaN] }], 1))
      .toThrow(/frame 0 dir is not a finite vector/)
  })

  it('refuses a non-finite origin', () => {
    expect(() => validateProjectionRequest([{ ...FRONT, origin: [Number.POSITIVE_INFINITY, 0, 0] }], 1))
      .toThrow(/frame 0 origin is not a finite vector/)
  })

  it('refuses an x_dir that is not unit length', () => {
    expect(() => validateProjectionRequest([{ ...FRONT, x_dir: [2, 0, 0] }], 1))
      .toThrow(/frame 0 x_dir is not unit length/)
  })

  it('refuses an x_dir that is not perpendicular to dir', () => {
    expect(() => validateProjectionRequest([{ ...FRONT, x_dir: [Math.SQRT1_2, 0, -Math.SQRT1_2] }], 1))
      .toThrow(/frame 0 x_dir is not perpendicular to dir/)
  })

  it('refuses a non-positive or non-finite unit scale', () => {
    for (const unit of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => validateProjectionRequest([FRONT], unit))
        .toThrow(/unitScale must be a positive finite number/)
    }
  })

  it('refuses a local cut border with a Bezier piece', () => {
    const frame: ViewFrame = {
      ...FRONT,
      cuts: [{
        origin: [0, 0, 0],
        normal: [0, 0, 1],
        boundary: [
          [[0, 0], [1, 0]],
          [[1, 0], [1, 1]],
          [[1, 1], [0.5, 1], [0.5, 0], [0, 0]],
        ],
      }],
    }
    expect(() => validateProjectionRequest([frame], 1))
      .toThrow(/frame 0 has a local cut whose border is not made of straight edges/)
  })

  it('projectViews refuses before it tries to build', async () => {
    await expect(projectViews({ id: 'd' }, undefined, [{ ...FRONT, dir: [1, 1, 1] }], [], 1))
      .rejects.toThrow(/frame 0 dir is not unit length/)
  })
})
