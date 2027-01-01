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

  it('refuses a frame origin other than the model origin', () => {
    expect(() => validateProjectionRequest([{ ...FRONT, origin: [3, 1, 2] }], 1))
      .toThrow(/frame 0 origin must be \[0, 0, 0\]/)
  })

  const wave = [[[0, 0], [2, 0.5], [5, -0.5], [7, 0]]] as const

  it('accepts a closed section end wave', () => {
    const frame: ViewFrame = {
      ...FRONT,
      section: { origin: [0, 0, 0], normal: [0, 0, 1], ends: { axis: 1, end: 10, wave } },
    }
    expect(() => validateProjectionRequest([frame], 1)).not.toThrow()
  })

  it('refuses crossing section ends', () => {
    const frame: ViewFrame = {
      ...FRONT,
      section: { origin: [0, 0, 0], normal: [0, 0, 1], ends: { axis: 1, start: 12, end: 10, wave } },
    }
    expect(() => validateProjectionRequest([frame], 1))
      .toThrow(/frame 0 section ends cross/)
  })

  it('refuses a section end axis outside 0 or 1', () => {
    const frame = {
      ...FRONT,
      section: { origin: [0, 0, 0], normal: [0, 0, 1], ends: { axis: 2, wave } },
    } as unknown as ViewFrame
    expect(() => validateProjectionRequest([frame], 1))
      .toThrow(/section ends axis must be 0 or 1/)
  })

  it('refuses a non-finite section end wave', () => {
    const frame: ViewFrame = {
      ...FRONT,
      section: {
        origin: [0, 0, 0],
        normal: [0, 0, 1],
        ends: { axis: 1, wave: [[[0, 0], [2, 0], [5, 0], [Number.NaN, 0]]] },
      },
    }
    expect(() => validateProjectionRequest([frame], 1))
      .toThrow(/section end wave piece 0 is not finite/)
  })

  it('refuses a wave whose pieces are not contiguous', () => {
    const frame: ViewFrame = {
      ...FRONT,
      section: {
        origin: [0, 0, 0],
        normal: [0, 0, 1],
        ends: {
          axis: 1,
          wave: [
            [[0, 0], [2, 0.5], [3, -0.5], [4, 0]],
            [[5, 0], [6, 0.5], [6.5, -0.5], [7, 0]],
          ],
        },
      },
    }
    expect(() => validateProjectionRequest([frame], 1))
      .toThrow(/wave piece 1 does not continue piece 0/)
  })

  it('refuses a wave that does not close across a period', () => {
    const frame: ViewFrame = {
      ...FRONT,
      section: {
        origin: [0, 0, 0],
        normal: [0, 0, 1],
        ends: { axis: 1, wave: [[[0, 0], [2, 0.5], [5, 0.5], [7, 1]]] },
      },
    }
    expect(() => validateProjectionRequest([frame], 1))
      .toThrow(/does not close across one period/)
  })

  const border = [
    [[0, 0], [10, 0]],
    [[10, 0], [10, 10]],
    [[10, 10], [0, 10]],
    [[0, 10], [0, 0]],
  ] as const

  it('accepts a closed straight local cut border', () => {
    const frame: ViewFrame = {
      ...FRONT,
      cuts: [{ origin: [0, 0, 0], normal: [0, 0, 1], boundary: border }],
    }
    expect(() => validateProjectionRequest([frame], 1)).not.toThrow()
  })

  it('refuses an unclosed local cut border', () => {
    const frame: ViewFrame = {
      ...FRONT,
      cuts: [{ origin: [0, 0, 0], normal: [0, 0, 1], boundary: border.slice(0, 3) }],
    }
    expect(() => validateProjectionRequest([frame], 1))
      .toThrow(/local cut border piece 0 does not start where piece 2 ends/)
  })

  it('refuses a degenerate local cut border piece', () => {
    const frame: ViewFrame = {
      ...FRONT,
      cuts: [{
        origin: [0, 0, 0],
        normal: [0, 0, 1],
        boundary: [
          [[0, 0], [0, 0]],
          [[0, 0], [10, 0]],
          [[10, 0], [10, 10]],
          [[10, 10], [0, 0]],
        ],
      }],
    }
    expect(() => validateProjectionRequest([frame], 1))
      .toThrow(/local cut border piece 0 is degenerate/)
  })
})
