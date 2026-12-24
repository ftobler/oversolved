// How far a point is from a drawn curve, given only the curve's own length
// parameter: what tells two lines apart that share one pointer reach.

import { describe, expect, it } from 'vitest'
import { distanceToCurve, nearestPick, type LengthCurve } from '../nearestLine'

function segment(a: [number, number], b: [number, number]): LengthCurve {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1])
  return {
    getTotalLength: () => length,
    getPointAtLength: at => ({
      x: a[0] + ((b[0] - a[0]) * at) / (length || 1),
      y: a[1] + ((b[1] - a[1]) * at) / (length || 1),
    }),
  }
}

function arc(radius: number, from: number, sweep: number): LengthCurve {
  return {
    getTotalLength: () => radius * sweep,
    getPointAtLength: at => ({
      x: radius * Math.cos(from + at / radius),
      y: radius * Math.sin(from + at / radius),
    }),
  }
}

/** A `<circle>` as the browser walks it: from 3 o'clock around to the very same
 *  point, in single precision. */
function circle(centre: [number, number], radius: number): LengthCurve {
  const length = Math.fround(2 * Math.PI * radius)
  return {
    getTotalLength: () => length,
    getPointAtLength: at => {
      const angle = at >= length ? 0 : at / radius
      return {
        x: Math.fround(centre[0] + radius * Math.cos(angle)),
        y: Math.fround(centre[1] + radius * Math.sin(angle)),
      }
    },
  }
}

describe('distanceToCurve', () => {
  it('measures to the nearest place on a long line, never past its ends', () => {
    const line = segment([0, 0], [400, 0])
    expect(distanceToCurve(line, [123.4, 0.3])).toBeCloseTo(0.3, 6)
    expect(distanceToCurve(line, [403, 4])).toBeCloseTo(5, 6)
    expect(distanceToCurve(line, [-3, -4])).toBeCloseTo(5, 6)
  })

  it('measures to an arc and leaves its open part open', () => {
    const threeQuarters = arc(3, Math.PI / 2, 1.5 * Math.PI)
    expect(distanceToCurve(threeQuarters, [-2.8, 0])).toBeCloseTo(0.2, 6)
    // In the open quarter the nearest place is an end of the arc.
    const at = 3 / Math.SQRT2
    expect(distanceToCurve(threeQuarters, [at, at])).toBeCloseTo(Math.hypot(at, 3 - at), 6)
  })

  it('measures to a closed circle just before the place it starts', () => {
    const hole = circle([210.3, 148.7], 20)
    for (const degrees of [-0.5, -1.4, -2.8, 0.5, 1.4, 2.8]) {
      const angle = (degrees * Math.PI) / 180
      const at: [number, number] = [210.3 + 20.1 * Math.cos(angle), 148.7 + 20.1 * Math.sin(angle)]
      expect(distanceToCurve(hole, at), `${degrees} degrees`).toBeCloseTo(0.1, 3)
    }
  })

  it('measures a folded polyline from its points', () => {
    // Forty long folds: far more of them than samples along the length find.
    const points = Array.from({ length: 41 }, (_, i) => [i * 0.5, i % 2 === 0 ? 0 : 80] as const)
    const shape = (tag: 'polyline' | 'polygon'): LengthCurve => ({
      tagName: tag,
      getAttribute: () => points.map(([x, y]) => `${x},${y}`).join(' '),
      getTotalLength: () => { throw new Error('a polyline is not sampled') },
      getPointAtLength: () => { throw new Error('a polyline is not sampled') },
    }) as LengthCurve
    // On the middle of the fold from (10, 0) to (10.5, 80).
    expect(distanceToCurve(shape('polyline'), [10.25, 40])).toBeCloseTo(0, 9)
    // A polygon also closes from the last point to the first.
    expect(distanceToCurve(shape('polygon'), [10.3, -1])).toBeCloseTo(1, 9)
    expect(distanceToCurve(shape('polyline'), [10.3, -1])).toBeCloseTo(Math.hypot(0.3, 1), 2)
  })

  it('measures to a curve of no length as to its point', () => {
    expect(distanceToCurve(segment([1, 1], [1, 1]), [4, 5])).toBeCloseTo(5, 9)
  })
})

describe('nearestPick', () => {
  const row = (pick: string, curve: LengthCurve) => ({ pick, element: curve as unknown as Element })

  it('asks no geometry when every line under the pointer is one pick', () => {
    const silent = row('e:v1:q', {
      getTotalLength: () => { throw new Error('measured') },
      getPointAtLength: () => { throw new Error('measured') },
    })
    expect(nearestPick([silent, silent], [0, 0])).toBe('e:v1:q')
    expect(nearestPick([], [0, 0])).toBeNull()
  })

  it('gives a model line the place it shares with a thread line drawn over it', () => {
    // A through thread ends on the exit edge, which reaches past it both ways.
    const end = row('h:v1:bore:end', segment([97, 50], [103, 50]))
    const exit = row('e:v1:exit', segment([80, 50], [120, 50]))
    expect(nearestPick([end, exit], [100, 50.4])).toBe('e:v1:exit')
    expect(nearestPick([exit, end], [100, 50.4])).toBe('e:v1:exit')
    // Apart from it, the thread line is still the nearer one.
    const blind = row('h:v1:bore:end', segment([97, 50.5], [103, 50.5]))
    expect(nearestPick([exit, blind], [100, 50.4])).toBe('h:v1:bore:end')
  })
})
