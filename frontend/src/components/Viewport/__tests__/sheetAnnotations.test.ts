// The flat view's line patterns as data: a dash pattern stays on its segment,
// starts with a dash, and the dash-dot pattern is four runs; the form cross is
// two arms through the marker's centre.

import { describe, expect, it } from 'vitest'
import { crossSegments, dashDotPattern, patternedSegments } from '@/components/Viewport/sheetAnnotations'

const a: [number, number, number] = [0, 0, 0]
const b: [number, number, number] = [10, 0, 0]

describe('patternedSegments', () => {
  it('splits a segment into dashed pieces that start at a and end at b', () => {
    const segments = patternedSegments(a, b, [2, 1])
    expect(segments.length).toBeGreaterThan(1)
    expect(segments[0][0]).toEqual(a)
    expect(segments[segments.length - 1][1]).toEqual(b)
    // Dash, gap, dash...: every dash pair lies inside the line, so no piece
    // overshoots it.
    for (const [start, end] of segments) {
      expect(start[0]).toBeLessThanOrEqual(end[0])
      expect(end[0]).toBeLessThanOrEqual(10)
    }
  })

  it('is empty for a zero length or an empty pattern', () => {
    expect(patternedSegments(a, a, [1, 1])).toEqual([])
    expect(patternedSegments(a, b, [])).toEqual([])
    expect(patternedSegments(a, b, [0, 0])).toEqual([])
  })

  it('clips the last dash at the end of a short line', () => {
    const segments = patternedSegments(a, [0.5, 0, 0], [2, 1])
    expect(segments).toHaveLength(1)
    expect(segments[0][1]).toEqual([0.5, 0, 0])
  })
})

describe('dashDotPattern', () => {
  it('is a dash, a gap, a dot and a gap', () => {
    expect(dashDotPattern(8, 4, 1.5)).toEqual([8, 4, 1.5, 4])
  })
})

describe('crossSegments', () => {
  it('draws two arms through the centre', () => {
    const segments = crossSegments([1, 2, 3], 0.5)
    expect(segments).toHaveLength(2)
    expect(segments[0]).toEqual([[0.5, 2, 3], [1.5, 2, 3]])
    expect(segments[1]).toEqual([[1, 1.5, 3], [1, 2.5, 3]])
  })

  it('lies in the flat plane it is given, not on the world axes', () => {
    // A fixed panel whose flat plane is YZ: the arms follow the payload axes.
    const segments = crossSegments([0, 0, 0], 2, [0, 1, 0], [0, 0, 1])
    expect(segments).toEqual([
      [[0, -2, 0], [0, 2, 0]],
      [[0, 0, -2], [0, 0, 2]],
    ])
  })
})
