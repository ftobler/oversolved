// The drawing Dimension tool's pure inference: the pick set classified by the
// part sketcher's trigger rule and the cursor judged by the sketcher's region
// helpers, mapped onto drawing kinds row by row.

import { describe, expect, it, vi } from 'vitest'
import type { Anchor } from '@/types/generated/drawing'
import {
  COINCIDENT_REJECT,
  CONCENTRIC_REJECT,
  dimensionPickShape,
  inferDrawingDimension,
  obliqueRadialReject,
  samePlacementKind,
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

describe('dimensionPickShape', () => {
  it('reads point roles as points and the element shape otherwise', () => {
    for (const role of ['start', 'end', 'mid', 'center', 'vertex'] as const) {
      expect(dimensionPickShape({ anchor: anchor('e', role), shape: 'line' })).toBe('point')
    }
    expect(dimensionPickShape({ anchor: anchor('f', { outline: { extreme: 'x_min' } }), shape: 'outline' })).toBe('point')
    expect(dimensionPickShape({ anchor: anchor('e'), shape: 'line' })).toBe('line')
    expect(dimensionPickShape({ anchor: anchor('f', 'axis'), shape: 'axis' })).toBe('line')
    expect(dimensionPickShape({ anchor: anchor('e'), shape: 'circle' })).toBe('circle')
    expect(dimensionPickShape({ anchor: anchor('e'), shape: 'ellipse' })).toBe('circle')
    expect(dimensionPickShape({ anchor: anchor('e'), shape: 'arc' })).toBe('arc')
    expect(dimensionPickShape({ anchor: anchor('e'), shape: 'ellipse_arc' })).toBe('arc')
    expect(dimensionPickShape({ anchor: anchor('e') })).toBeNull()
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
