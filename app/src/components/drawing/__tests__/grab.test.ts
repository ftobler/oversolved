// What a press on the sheet would drag, row by row: the table the hover outline
// and the press share.

import { describe, expect, it } from 'vitest'
import type { DrawingGrabShapes, DrawingPickInfo } from '@/drawing/engine'
import { GRAB_REACH_PX, grabAt, type Grab } from '@/components/drawing/grab'

const SCALE = 0.1
/** The reach in sheet millimetres at that scale. */
const REACH = GRAB_REACH_PX * SCALE

const word = (centre: [number, number]) => ({ centre, size: [10, 4] as [number, number], angle: 0 })

// d1 and d2 share the corner at 0, 0; n1 points at 50, 50.
const SHAPES: Record<string, DrawingGrabShapes> = {
  d1: { text: word([20, -10]), points: [{ at: [0, 0], slot: 'a' }, { at: [40, 0], slot: 'b' }] },
  d2: { text: word([-10, 20]), points: [{ at: [0, 0], slot: 'b' }, { at: [0, 40], slot: 'a' }] },
  // A dimension no longer than its number.
  short: {
    text: { centre: [100, 0], size: [2, 1], angle: Math.PI / 2 },
    points: [{ at: [99.5, 0], slot: 'a' }, { at: [100.6, 0], slot: 'b' }],
  },
  n1: { text: word([70, 70]), points: [{ at: [50, 50], slot: 'tip' }] },
  t1: { text: word([10, 90]), points: [] },
  v1: { text: word([20, 60]), points: [] },
}

const INFO = {
  d1: { kind: 'dimension', feature: 'd1', view: 'v1' },
  d2: { kind: 'dimension', feature: 'd2', view: 'v1' },
  short: { kind: 'dimension', feature: 'short', view: 'v1' },
  n1: { kind: 'note', feature: 'n1' },
  t1: { kind: 'text', feature: 't1' },
  edge: { kind: 'edge', view: 'v1' },
  label: { kind: 'view_label', view: 'v1' },
  mark: { kind: 'centre_mark', feature: 'm1', view: 'v1' },
  title: { kind: 'title', feature: 's1', field: 'title' },
  cut: { kind: 'section_line', view: 'v2' },
  circle: { kind: 'detail_circle', view: 'v3' },
} satisfies Record<string, DrawingPickInfo>

function press(at: [number, number], on: keyof typeof INFO | null, selection: string[] = [], mmPerPx = SCALE) {
  return grabAt({
    at, mmPerPx, info: on === null ? null : INFO[on], selection, shapesOf: id => SHAPES[id] ?? null,
  })
}

const side = (id: string, point: number): Grab => ({ kind: 'side', id, point })

describe('what a press would drag', () => {
  it.each<[string, Grab | null, Grab | null]>([
    ['a dimension anywhere on it', press([20, 0], 'd1'), { kind: 'dimension', id: 'd1' }],
    ['a dimension near side A', press([1, 0], 'd1'), side('d1', 0)],
    ['a dimension near side B', press([39, 0], 'd1'), side('d1', 1)],
    ['a note\'s words or its line', press([60, 60], 'n1'), { kind: 'note', id: 'n1' }],
    ['a note\'s line near its tip', press([51, 50], 'n1'), { kind: 'tip', id: 'n1', point: 0 }],
    ['a text', press([10, 90], 't1'), { kind: 'note', id: 't1' }],
    ['a view name', press([20, 60], 'label'), { kind: 'label', id: 'v1' }],
    ['a projection', press([20, 20], 'edge'), { kind: 'view', id: 'v1' }],
    ['a cut line', press([20, 20], 'cut'), { kind: 'section_line', id: 'v2' }],
    ['a detail\'s circle', press([20, 20], 'circle'), { kind: 'detail_circle', id: 'v3' }],
    ['a centre mark', press([20, 20], 'mark'), null],
    ['the title block', press([20, 20], 'title'), null],
    ['empty paper', press([20, 20], null), null],
  ])('%s', (_name, grab, expected) => {
    expect(grab).toEqual(expected)
  })

  it.each<[string, string[], keyof typeof INFO | null, Grab | null]>([
    ['nothing selected, on the first one', [], 'd1', side('d1', 0)],
    ['nothing selected, on the second one', [], 'd2', side('d2', 0)],
    ['nothing selected, on the projection', [], 'edge', { kind: 'view', id: 'v1' }],
    ['nothing selected, beside everything', [], null, null],
    ['the first one selected, on the second one', ['d1'], 'd2', side('d1', 0)],
    ['the second one selected, on the first one', ['d2'], 'd1', side('d2', 0)],
    ['one selected, on the projection', ['d2'], 'edge', side('d2', 0)],
    ['one selected, beside everything', ['d2'], null, side('d2', 0)],
    ['both selected, on the projection', ['d1', 'd2'], 'edge', { kind: 'view', id: 'v1' }],
    ['the projection selected', ['v1'], 'edge', { kind: 'view', id: 'v1' }],
  ])('a corner two dimensions share: %s', (_name, selection, on, expected) => {
    expect(press([0.5, 0.5], on, selection)).toEqual(expected)
  })

  it('reaches 20 pixels at every zoom, and not further', () => {
    expect(GRAB_REACH_PX).toBe(20)
    for (const mmPerPx of [0.5, 0.02]) {
      expect(press([20 * mmPerPx - 1e-6, 0], null, ['d1'], mmPerPx)).toEqual(side('d1', 0))
      expect(press([20 * mmPerPx + 1e-6, 0], null, ['d1'], mmPerPx)).toBeNull()
    }
  })

  it('takes the nearer of two points in reach', () => {
    const wide = { mmPerPx: 3, on: 'd1' as const }
    expect(press([19, 0], wide.on, [], wide.mmPerPx)).toEqual(side('d1', 0))
    expect(press([21, 0], wide.on, [], wide.mmPerPx)).toEqual(side('d1', 1))
  })

  it('leaves the number of a short dimension to be moved, selected or not', () => {
    // The number is turned upright: 1 mm wide and 2 mm tall.
    for (const selection of [[], ['short']]) {
      expect(press([100, 0.9], 'short', selection)).toEqual({ kind: 'dimension', id: 'short' })
      expect(press([100.6, 0.1], 'short', selection)).toEqual(side('short', 1))
    }
    expect(REACH).toBeGreaterThan(1)
  })
})
