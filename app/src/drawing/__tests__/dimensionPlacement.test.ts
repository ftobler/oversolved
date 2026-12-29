// The drawing Dimension tool's pure inference: the pick set classified by the
// part sketcher's trigger rule and the cursor judged by the sketcher's region
// helpers, mapped onto drawing kinds row by row.

import { describe, expect, it, vi } from 'vitest'
import type { DrawingAnchorResult } from '@/drawing/engine'
import type { Anchor } from '@/types/generated/drawing'
import {
  COINCIDENT_REJECT,
  CONCENTRIC_REJECT,
  dimensionPickOf,
  dimensionPickShape,
  inferDrawingDimension,
  obliqueRadialReject,
  SAME_AXIS_REJECT,
  SAME_TRIMMED_REJECT,
  samePlacementKind,
  sideTakes,
  type DrawingDimensionPick,
  type InferenceView,
} from '../dimensionPlacement'

const PRINCIPAL: InferenceView = { axonometric: false }

function anchor(ref: string, role: Anchor['role'] = 'whole'): Anchor {
  return { ref, role }
}

function line(ref: string, start: [number, number], end: [number, number]): DrawingDimensionPick {
  return {
    anchor: anchor(ref),
    shape: 'line',
    oblique: false,
    point: [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2],
    span: [start, end],
  }
}

function point(ref: string, at: [number, number]): DrawingDimensionPick {
  return { anchor: anchor(ref, 'vertex'), shape: 'point', oblique: false, point: at }
}

function circle(ref: string, centre: [number, number], radius: number): DrawingDimensionPick {
  return { anchor: anchor(ref), shape: 'circle', oblique: false, point: centre, radius }
}

function arc(ref: string, centre: [number, number], radius: number): DrawingDimensionPick {
  return { anchor: anchor(ref), shape: 'arc', oblique: false, point: centre, radius }
}

function kindOf(picks: DrawingDimensionPick[], cursor: [number, number], view = PRINCIPAL) {
  const inferred = inferDrawingDimension(picks, cursor, view)
  if (inferred.status !== 'hang') return inferred.status === 'refuse' ? inferred.message : inferred.status
  return inferred.kind
}

describe('sideTakes', () => {
  const picks = {
    point: point('p', [0, 0]),
    line: line('l', [0, 0], [10, 0]),
    outline: { ...line('o', [0, 0], [10, 0]), revolved: true },
    circle: circle('c', [0, 0], 5),
    arc: arc('a', [0, 0], 5),
  }

  it.each([
    ['linear', false, ['point', 'circle', 'arc']],
    ['aligned', false, ['point', 'line', 'outline', 'circle', 'arc']],
    ['angle', false, ['line', 'outline']],
    ['radius', false, ['circle', 'arc']],
    ['diameter', false, ['circle', 'arc']],
    ['diameter', true, ['outline']],
  ] as const)('lands a side of a %s dimension (paired: %s) on %j', (kind, paired, taken) => {
    const answer = Object.entries(picks).filter(([, pick]) => sideTakes(kind, paired, pick)).map(([name]) => name)
    expect(answer).toEqual(taken)
  })
})

describe('inferDrawingDimension', () => {
  it('measures one line by the box rule over its ends', () => {
    const horizontal = line('h', [0, 0], [10, 0])
    expect(kindOf([horizontal], [5, 8])).toEqual({ kind: 'linear', along: 'view_x' })
    expect(kindOf([horizontal], [5, -8])).toEqual({ kind: 'linear', along: 'view_x' })
    // Beside a horizontal line, off its zero-height strip: the direct length.
    expect(kindOf([horizontal], [14, 3])).toEqual({ kind: 'aligned' })
    const vertical = line('v', [0, 0], [0, 10])
    expect(kindOf([vertical], [8, 5])).toEqual({ kind: 'linear', along: 'view_y' })
    expect(kindOf([vertical], [3, 14])).toEqual({ kind: 'aligned' })
    const slanted = line('s', [0, 0], [10, 6])
    expect(kindOf([slanted], [5, 12])).toEqual({ kind: 'linear', along: 'view_x' })
    expect(kindOf([slanted], [-4, 3])).toEqual({ kind: 'linear', along: 'view_y' })
    expect(kindOf([slanted], [14, 10])).toEqual({ kind: 'aligned' })
    expect(kindOf([slanted], [5, 3])).toEqual({ kind: 'aligned' })
  })

  it('gives an arc its radius', () => {
    expect(kindOf([arc('a', [0, 0], 5)], [9, 9])).toEqual({ kind: 'radius' })
  })

  it('gives a face-on circle a radial diameter over it or in a corner, linear above, below and beside', () => {
    const hole = circle('c', [0, 0], 5)
    expect(kindOf([hole], [1, 1])).toEqual({ kind: 'diameter' })
    expect(kindOf([hole], [9, 9])).toEqual({ kind: 'diameter' })
    expect(kindOf([hole], [2, 9])).toEqual({ kind: 'diameter', along: 'view_x' })
    expect(kindOf([hole], [2, -9])).toEqual({ kind: 'diameter', along: 'view_x' })
    expect(kindOf([hole], [9, 2])).toEqual({ kind: 'diameter', along: 'view_y' })
  })

  it('keeps a radial diameter in an axonometric view and refuses an oblique circle in a principal one', () => {
    const rim: DrawingDimensionPick = { anchor: anchor('rim'), shape: 'circle', oblique: true, point: [0, 0] }
    expect(kindOf([rim], [2, 9], { axonometric: true })).toEqual({ kind: 'diameter' })
    expect(kindOf([rim], [2, 9])).toBe('Diameter needs the circle seen face on in this view')
    const rimArc: DrawingDimensionPick = { ...rim, shape: 'arc' }
    expect(kindOf([rimArc], [2, 9], { axonometric: true })).toEqual({ kind: 'radius' })
    expect(kindOf([rimArc], [2, 9])).toBe('Radius needs the circle seen face on in this view')
  })

  describe('on a cosmetic thread', () => {
    type Part = 'major' | 'major_b' | 'end'
    const threadLine = (part: Part, start: [number, number], end: [number, number], ref = 'bore') =>
      ({ ...line(ref, start, end), anchor: anchor(ref, { thread: { part } }) })
    const left = threadLine('major', [0, 0], [0, 8])
    const right = threadLine('major_b', [6, 0], [6, 8])

    it('hangs the diameter on one major line, wherever the text is', () => {
      for (const pick of [left, right]) {
        for (const cursor of [[3, 4], [3, 20], [20, 4], [20, 20]] as [number, number][]) {
          expect(inferDrawingDimension([pick], cursor, PRINCIPAL)).toEqual({
            status: 'hang', kind: { kind: 'diameter' }, a: pick.anchor,
          })
        }
      }
    })

    it('hangs the same diameter for both lines of one thread, not their distance', () => {
      expect(inferDrawingDimension([left, right], [3, 20], PRINCIPAL)).toEqual({
        status: 'hang', kind: { kind: 'diameter' }, a: left.anchor,
      })
      expect(inferDrawingDimension([right, left], [3, 20], PRINCIPAL)).toEqual({
        status: 'hang', kind: { kind: 'diameter' }, a: right.anchor,
      })
    })

    it('measures the distance between lines of two threads, or of two instances', () => {
      const other = threadLine('major', [30, 0], [30, 8], 'bore2')
      expect(kindOf([left, other], [15, 20])).toEqual({ kind: 'aligned' })
      const placed = { ...right, anchor: { ...right.anchor, instance: 'b' } }
      expect(kindOf([left, placed], [3, 20])).toEqual({ kind: 'aligned' })
    })

    it('measures from a major line to another element', () => {
      const side = line('side', [40, 0], [40, 20])
      expect(inferDrawingDimension([left, side], [20, 30], PRINCIPAL)).toEqual({
        status: 'hang', kind: { kind: 'aligned' }, a: left.anchor, b: side.anchor,
      })
    })

    it('measures the tapped depth from the thread end to the entry edge', () => {
      const end = threadLine('end', [0, 8], [6, 8])
      expect(kindOf([end, line('entry', [0.5, 0], [5.5, 0])], [20, 4])).toEqual({ kind: 'aligned' })
      // Alone the end is a line like any other.
      expect(kindOf([end], [3, 20])).toEqual({ kind: 'linear', along: 'view_x' })
    })

    it('takes the arc of the end view as the circle it stands for', () => {
      const answer = {
        anchor: anchor('bore', { thread: { part: 'major' } }),
        shape: 'circle', point: [0, 0], radius: 3,
      } as unknown as DrawingAnchorResult
      const pick = dimensionPickOf(answer)!
      expect(kindOf([pick], [1, 1])).toEqual({ kind: 'diameter' })
      expect(kindOf([pick], [1, 9])).toEqual({ kind: 'diameter', along: 'view_x' })
    })
  })

  it('waits for a second element after a point', () => {
    expect(kindOf([point('p', [0, 0])], [5, 5])).toBe('wait')
    expect(kindOf([], [5, 5])).toBe('wait')
  })

  it('measures two points by the box rule and keeps both anchors', () => {
    const a = point('p', [0, 0])
    const b = point('q', [10, 4])
    expect(kindOf([a, b], [5, 10])).toEqual({ kind: 'linear', along: 'view_x' })
    expect(kindOf([a, b], [14, 2])).toEqual({ kind: 'linear', along: 'view_y' })
    expect(kindOf([a, b], [14, 10])).toEqual({ kind: 'aligned' })
    expect(inferDrawingDimension([a, b], [5, 10], PRINCIPAL)).toEqual({
      status: 'hang', kind: { kind: 'linear', along: 'view_x' }, a: a.anchor, b: b.anchor,
    })
  })

  it('reads two crossing lines as an angle and two parallel lines as their distance', () => {
    const bottom = line('b', [0, 0], [10, 0])
    const side = line('s', [0, 0], [0, 10])
    expect(kindOf([bottom, side], [3, 3])).toEqual({ kind: 'angle' })
    // Lines that do not meet still have an angle where their lines cross.
    const apart = line('t', [20, 5], [30, 15])
    expect(kindOf([bottom, apart], [3, 3])).toEqual({ kind: 'angle' })
    const top = line('t', [0, 6], [10, 6])
    expect(kindOf([bottom, top], [14, 3])).toEqual({ kind: 'aligned' })
    // Two mated parts carry the solver's pose noise.
    expect(kindOf([bottom, line('n', [0, 6], [10, 6 + 1e-7])], [14, 3])).toEqual({ kind: 'aligned' })
  })

  it('reads the two side outlines of one cylinder as its diameter', () => {
    const side = (ref: string, extreme: 'x_min' | 'x_max', x: number, instance?: string): DrawingDimensionPick => ({
      ...line(ref, [x, 0], [x, 10]),
      anchor: { ref, role: { outline: { extreme } }, ...(instance !== undefined && { instance }) },
      revolved: true,
    })
    const left = side('pin', 'x_min', 0)
    const right = side('pin', 'x_max', 6)
    expect(inferDrawingDimension([left, right], [3, 14], PRINCIPAL)).toEqual({
      status: 'hang', kind: { kind: 'diameter' }, a: left.anchor, b: right.anchor,
    })
    expect(kindOf([left], [-4, 5])).toEqual({ kind: 'linear', along: 'view_y' })
    // Another face, another instance of the same part, or a face with no axis:
    // the gap between two lines.
    expect(kindOf([left, side('other', 'x_max', 6)], [3, 14])).toEqual({ kind: 'aligned' })
    expect(kindOf([side('pin', 'x_min', 0, 'a'), side('pin', 'x_max', 6, 'b')], [3, 14])).toEqual({ kind: 'aligned' })
    expect(kindOf([{ ...left, revolved: false }, { ...right, revolved: false }], [3, 14])).toEqual({ kind: 'aligned' })
    // A cone's two sides meet.
    const slanted: DrawingDimensionPick = { ...right, span: [[6, 0], [4, 10]] }
    expect(kindOf([left, slanted], [3, 14])).toEqual({ kind: 'angle' })
  })

  it('measures a point or a circle to a line as aligned', () => {
    const bottom = line('b', [0, 0], [10, 0])
    expect(kindOf([point('p', [4, 6]), bottom], [5, 10])).toEqual({ kind: 'aligned' })
    expect(kindOf([bottom, point('p', [4, 6])], [5, 10])).toEqual({ kind: 'aligned' })
    expect(kindOf([circle('c', [4, 6], 2), bottom], [5, 10])).toEqual({ kind: 'aligned' })
    expect(kindOf([bottom, arc('a', [4, 6], 2)], [5, 10])).toEqual({ kind: 'aligned' })
  })

  it('measures a point to a circle centre by the box rule', () => {
    const p = point('p', [0, 0])
    const c = circle('c', [10, 4], 2)
    expect(kindOf([p, c], [5, 10])).toEqual({ kind: 'linear', along: 'view_x' })
    expect(kindOf([c, p], [14, 2])).toEqual({ kind: 'linear', along: 'view_y' })
    expect(kindOf([p, c], [14, 10])).toEqual({ kind: 'aligned' })
  })

  it('refuses a point picked twice and points that coincide in a principal view', () => {
    const p = point('p', [0, 0])
    expect(kindOf([p, p], [5, 10])).toBe(COINCIDENT_REJECT)
    // Another vertex behind the first: nothing to measure in the view plane.
    expect(kindOf([p, point('q', [0, 0])], [5, 10])).toBe(COINCIDENT_REJECT)
    expect(kindOf([p, circle('c', [0, 0], 3)], [5, 10])).toBe(COINCIDENT_REJECT)
    // An axonometric view measures the depth between them.
    expect(kindOf([p, point('q', [0, 0])], [5, 10], { axonometric: true })).toEqual({ kind: 'aligned' })
    expect(kindOf([p, p], [5, 10], { axonometric: true })).toBe(COINCIDENT_REJECT)
  })

  it('measures two circles centre to centre and refuses concentric ones', () => {
    const left = circle('l', [0, 0], 2)
    const right = arc('r', [10, 4], 3)
    expect(kindOf([left, right], [5, 10])).toEqual({ kind: 'linear', along: 'view_x' })
    expect(kindOf([left, right], [14, 2])).toEqual({ kind: 'linear', along: 'view_y' })
    expect(kindOf([left, right], [14, 10])).toEqual({ kind: 'aligned' })
    expect(kindOf([left, circle('o', [0, 0], 4)], [5, 10])).toBe(CONCENTRIC_REJECT)
  })

  it('reads the same element twice as that element alone, without a second anchor', () => {
    const bottom = line('b', [0, 0], [10, 0])
    expect(inferDrawingDimension([bottom, bottom], [5, 8], PRINCIPAL)).toEqual({
      status: 'hang', kind: { kind: 'linear', along: 'view_x' }, a: bottom.anchor,
    })
    const hole = circle('c', [0, 0], 5)
    expect(kindOf([hole, hole], [1, 1])).toEqual({ kind: 'diameter' })
  })

  it('asks the engine for a point pair in an axonometric view and falls back to the box rule', () => {
    const a = point('p', [0, 0])
    const b = point('q', [10, 4])
    const engineKind = vi.fn(() => ({ kind: 'linear' as const, along: [0, 0, 1] as [number, number, number] }))
    expect(kindOf([a, b], [5, 10], { axonometric: true, engineKind })).toEqual({ kind: 'linear', along: [0, 0, 1] })
    expect(engineKind).toHaveBeenCalledWith(a.anchor, b.anchor)
    const bottom = line('b', [0, 0], [10, 0])
    expect(kindOf([bottom], [5, 8], { axonometric: true, engineKind })).toEqual({ kind: 'linear', along: [0, 0, 1] })
    expect(engineKind).toHaveBeenLastCalledWith(bottom.anchor, undefined)
    expect(kindOf([a, b], [5, 10], { axonometric: true, engineKind: () => null }))
      .toEqual({ kind: 'linear', along: 'view_x' })
    // A principal view never asks.
    engineKind.mockClear()
    kindOf([a, b], [5, 10], { axonometric: false, engineKind })
    expect(engineKind).not.toHaveBeenCalled()
  })
})

describe('inferDrawingDimension on centre marks', () => {
  // The engine's answers for a cross and a centre line, through the tool's own
  // conversion.
  const answer = (overrides: Partial<DrawingAnchorResult>): DrawingDimensionPick => {
    const pick = dimensionPickOf({ anchor: anchor('?'), view: 'v1', source: 's', generation: 'g', ...overrides })
    if (pick === null) throw new Error('no pick')
    return pick
  }
  const cross = (ref: string, at: [number, number]) =>
    answer({ anchor: anchor(ref, 'center'), shape: 'point', point: at })
  const centreLine = (ref: string, start: [number, number], end: [number, number]) =>
    answer({ anchor: anchor(ref, 'axis'), shape: 'axis', span: [start, end] })
  const straightOutline = (ref: string, start: [number, number], end: [number, number]) =>
    answer({ anchor: anchor(ref, { outline: { extreme: 'x_max' } }), shape: 'outline', point: start, span: [start, end] })

  const upright = centreLine('u', [0, 0], [0, 20])

  it('waits for a second element after one mark or one centre line', () => {
    expect(kindOf([cross('m', [0, 0])], [5, 5])).toBe('wait')
    expect(kindOf([upright], [5, 5])).toBe('wait')
    expect(kindOf([upright], [5, 5], { axonometric: true, engineKind: () => ({ kind: 'aligned' }) })).toBe('wait')
  })

  it('refuses the same centre line twice', () => {
    expect(kindOf([upright, upright], [5, 5])).toBe(SAME_AXIS_REJECT)
  })

  it('measures a mark to a mark, a point or a circle by the box rule', () => {
    const mark = cross('m', [0, 0])
    for (const other of [cross('n', [10, 4]), point('p', [10, 4]), circle('c', [10, 4], 3)]) {
      for (const picks of [[mark, other], [other, mark]]) {
        expect(kindOf(picks, [5, 10])).toEqual({ kind: 'linear', along: 'view_x' })
        expect(kindOf(picks, [14, 2])).toEqual({ kind: 'linear', along: 'view_y' })
        expect(kindOf(picks, [14, 10])).toEqual({ kind: 'aligned' })
      }
    }
    // The circle the mark stands on is no second element.
    expect(kindOf([mark, circle('c', [0, 0], 3)], [5, 10])).toBe(COINCIDENT_REJECT)
  })

  it('measures a mark or a circle square to a line, a straight outline or a centre line', () => {
    const lines = [line('e', [10, 0], [10, 20]), straightOutline('o', [10, 0], [10, 20]), upright]
    for (const target of lines) {
      expect(kindOf([cross('m', [3, 4]), target], [5, 10])).toEqual({ kind: 'aligned' })
      expect(kindOf([target, cross('m', [3, 4])], [5, 10])).toEqual({ kind: 'aligned' })
    }
    expect(kindOf([upright, point('p', [3, 4])], [5, 10])).toEqual({ kind: 'aligned' })
    expect(kindOf([upright, circle('c', [3, 4], 2)], [5, 10])).toEqual({ kind: 'aligned' })
  })

  it('measures a centre line to a parallel line as their distance and to any other as an angle', () => {
    for (const parallel of [
      centreLine('w', [10, 5], [10, 15]),
      line('e', [10, 20], [10, 0]),
      straightOutline('o', [10, 0], [10, 20]),
    ]) {
      expect(kindOf([upright, parallel], [5, 30])).toEqual({ kind: 'aligned' })
    }
    expect(kindOf([upright, centreLine('w', [0, 0], [10, 10])], [5, 30])).toEqual({ kind: 'angle' })
    expect(kindOf([line('e', [0, 0], [10, 0]), upright], [5, 30])).toEqual({ kind: 'angle' })
  })
})

describe('dimensionPickShape', () => {
  it('reads point roles as points and the element shape otherwise', () => {
    for (const role of ['start', 'end', 'mid', 'center', 'vertex'] as const) {
      expect(dimensionPickShape({ anchor: anchor('e', role), shape: 'line' })).toBe('point')
    }
    expect(dimensionPickShape({ anchor: anchor('e'), shape: 'line' })).toBe('line')
    expect(dimensionPickShape({ anchor: anchor('f', 'axis'), shape: 'axis' })).toBe('line')
    expect(dimensionPickShape({ anchor: anchor('e'), shape: 'circle' })).toBe('circle')
    expect(dimensionPickShape({ anchor: anchor('e'), shape: 'ellipse' })).toBe('circle')
    expect(dimensionPickShape({ anchor: anchor('e'), shape: 'arc' })).toBe('arc')
    expect(dimensionPickShape({ anchor: anchor('e'), shape: 'ellipse_arc' })).toBe('arc')
    expect(dimensionPickShape({ anchor: anchor('e') })).toBeNull()
  })
})

describe('an outline pick', () => {
  const result: DrawingAnchorResult = {
    anchor: anchor('f', { outline: { extreme: 'x_min' } }),
    view: 'v1', source: 's', generation: 'g', shape: 'outline', point: [1, 2],
  }
  const axis: Anchor = anchor('f', 'axis')

  it('is a line with a span, a circle with a radius and a point otherwise', () => {
    expect(dimensionPickOf(result)).toMatchObject({ shape: 'point', oblique: false })
    expect(dimensionPickOf({ ...result, radius: 4 })).toMatchObject({ shape: 'circle', oblique: false, radius: 4 })
    const straight: DrawingAnchorResult = { ...result, span: [[1, 0], [1, 4]] }
    expect(dimensionPickOf(straight)).toMatchObject({ shape: 'line', span: [[1, 0], [1, 4]] })
    expect(dimensionPickOf(straight)?.revolved).toBeUndefined()
    expect(dimensionPickOf({ ...straight, centre_mark: axis })?.revolved).toBe(true)
  })
})

describe('a cut edge pick', () => {
  const role = (ref: string, cut: object = {}): Anchor => ({ ref, role: { section_edge: cut } })
  const answer = (over: Partial<DrawingAnchorResult>): DrawingAnchorResult =>
    ({ view: 'v1', source: 's', generation: 'g', anchor: role('f1'), shape: 'section_edge', ...over })
  const cut = (ref: string, a: [number, number], b: [number, number], over: Partial<DrawingAnchorResult> = {}) =>
    dimensionPickOf(answer({ anchor: role(ref), span: [a, b], point: a, ...over }))!

  it('is a line, a round by its shape, and a point at its end or middle', () => {
    expect(dimensionPickShape(answer({ span: [[0, 0], [5, 0]] }))).toBe('line')
    expect(dimensionPickShape(answer({ shape: 'arc', radius: 3 }))).toBe('arc')
    expect(dimensionPickShape(answer({ shape: 'circle', radius: 3 }))).toBe('circle')
    expect(dimensionPickShape(answer({ anchor: role('f1', { rank: 1, extreme: 'x_min', at: 'mid' }) }))).toBe('point')
    // A round on its centre is still the whole round.
    expect(dimensionPickShape(answer({ shape: 'arc', radius: 3, anchor: role('f1', { at: 'center' }) }))).toBe('arc')
  })

  it('is nothing to measure when it is a whole curve that is no round', () => {
    expect(dimensionPickShape(answer({}))).toBeNull()
  })

  it('gives two parallel edges their distance and two slanted ones their angle', () => {
    const wall = cut('f1', [0, 0], [0, 20])
    expect(kindOf([wall, cut('f2', [4, 0], [4, 20])], [2, 30])).toEqual({ kind: 'aligned' })
    expect(kindOf([wall, cut('f2', [4, 0], [9, 20])], [2, 30])).toEqual({ kind: 'angle' })
  })

  it('gives one straight edge its length and an arc its radius', () => {
    expect(kindOf([cut('f1', [0, 0], [0, 20])], [-8, 10])).toEqual({ kind: 'linear', along: 'view_y' })
    const round = dimensionPickOf(answer({ shape: 'arc', point: [0, 0], radius: 3 }))!
    expect(kindOf([round], [8, 8])).toEqual({ kind: 'radius' })
  })

  it('waits for a second element on an edge the border of a local cut trims', () => {
    const trimmed = cut('f1', [0, 0], [20, 0], { trimmed: true })
    expect(kindOf([trimmed], [10, 5])).toBe('wait')
    expect(kindOf([trimmed, trimmed], [10, 5])).toBe(SAME_TRIMMED_REJECT)
    expect(kindOf([trimmed, cut('f2', [0, 8], [20, 8], { trimmed: true })], [30, 4])).toEqual({ kind: 'aligned' })
  })
})

describe('samePlacementKind', () => {
  it('compares kind and direction, names and vectors alike', () => {
    expect(samePlacementKind({ kind: 'aligned' }, { kind: 'aligned' })).toBe(true)
    expect(samePlacementKind({ kind: 'aligned' }, { kind: 'linear', along: 'view_x' })).toBe(false)
    expect(samePlacementKind({ kind: 'linear', along: 'view_x' }, { kind: 'linear', along: 'view_y' })).toBe(false)
    expect(samePlacementKind({ kind: 'linear', along: [1, 0, 0] }, { kind: 'linear', along: [1, 0, 0] })).toBe(true)
    expect(samePlacementKind({ kind: 'linear', along: [1, 0, 0] }, { kind: 'linear', along: [0, 1, 0] })).toBe(false)
    expect(samePlacementKind({ kind: 'linear', along: [1, 0, 0] }, { kind: 'linear', along: 'x' })).toBe(false)
    expect(samePlacementKind({ kind: 'diameter' }, { kind: 'diameter', along: 'view_x' })).toBe(false)
  })
})

describe('obliqueRadialReject', () => {
  it('names the refused radial kind for an oblique circle or arc and nothing else', () => {
    expect(obliqueRadialReject('ellipse')).toBe('Diameter needs the circle seen face on in this view')
    expect(obliqueRadialReject('ellipse_arc')).toBe('Radius needs the circle seen face on in this view')
    expect(obliqueRadialReject('circle')).toBeNull()
    expect(obliqueRadialReject('arc')).toBeNull()
    expect(obliqueRadialReject('line')).toBeNull()
    expect(obliqueRadialReject(undefined)).toBeNull()
  })
})
