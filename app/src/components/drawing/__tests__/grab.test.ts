// What a press on the sheet would drag, and which marks show it, row by row.

import { describe, expect, it } from 'vitest'
import type { DrawingGrabShapes, DrawingPickInfo } from '@/drawing/engine'
import { GRAB_OUTLINE_PX, GRAB_REACH_PX, grabAt, grabMarks, type Grab } from '@/components/drawing/grab'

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
  r1: { text: word([200, 20]), points: [{ at: [200, 0], slot: 'a' }] },
  v1: { text: word([20, 60]), points: [] },
}

const INFO = {
  d1: { kind: 'dimension', feature: 'd1', view: 'v1' },
  d2: { kind: 'dimension', feature: 'd2', view: 'v1' },
  short: { kind: 'dimension', feature: 'short', view: 'v1' },
  n1: { kind: 'note', feature: 'n1' },
  t1: { kind: 'text', feature: 't1' },
  r1: { kind: 'dimension', feature: 'r1', view: 'v1' },
  // Not drawn yet, so it has no shapes.
  fresh: { kind: 'dimension', feature: 'fresh', view: 'v1' },
  edge: { kind: 'edge', view: 'v1' },
  label: { kind: 'view_label', view: 'v1' },
  mark: { kind: 'centre_mark', feature: 'm1', view: 'v1' },
  title: { kind: 'title', feature: 's1', field: 'title' },
  cut: { kind: 'section_line', view: 'v2' },
  sectionLabel: { kind: 'section_label', view: 'v2', end: 'start' },
  circle: { kind: 'detail_circle', view: 'v3' },
  circleLabel: { kind: 'detail_label', view: 'v3' },
  localCut: { kind: 'local_cut', feature: 'c1', view: 'v1', traced: false },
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
    ['a label at its end', press([20, 20], 'sectionLabel'), { kind: 'section_label', id: 'v2', end: 'start' }],
    ['a detail\'s circle', press([20, 20], 'circle'), { kind: 'detail_circle', id: 'v3' }],
    ['the label beside it', press([20, 20], 'circleLabel'), { kind: 'detail_label', id: 'v3' }],
    ['a centre mark', press([20, 20], 'mark'), null],
    ['a local cut border', press([20, 20], 'localCut'), null],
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

describe('which marks show', () => {
  const infoOf = (id: string) => INFO[id as keyof typeof INFO] ?? null

  function marks(
    pointer: { at: [number, number]; on: keyof typeof INFO | null } | null,
    selection: string[] = [],
    held: Grab | null = null,
  ) {
    return grabMarks({
      held,
      under: pointer === null ? null : press(pointer.at, pointer.on, selection),
      at: pointer?.at ?? null,
      mmPerPx: SCALE,
      selection,
      infoOf,
      shapesOf: id => SHAPES[id] ?? null,
    })
  }

  const number = (id: string): Grab => ({ kind: 'dimension', id })
  const words = (id: string): Grab => ({ kind: 'note', id })
  const tip: Grab = { kind: 'tip', id: 'n1', point: 0 }
  const D1 = [number('d1'), side('d1', 0), side('d1', 1)]
  const R1 = [number('r1'), side('r1', 0)]
  const N1 = [words('n1'), tip]

  // The number or words, a place near a side or the tip, and one on the lines
  // that is neither.
  const ITEMS = [
    { id: 'd1', all: D1, onWords: [20, -10], nearPoint: [1, 0], onLine: [20, 0], near: side('d1', 0) },
    { id: 'r1', all: R1, onWords: [200, 20], nearPoint: [200, 1], onLine: [200, 10], near: side('r1', 0) },
    { id: 'n1', all: N1, onWords: [70, 70], nearPoint: [51, 50], onLine: [60, 60], near: tip },
  ] as Array<{
    id: 'd1' | 'r1' | 'n1'; all: Grab[]; near: Grab
    onWords: [number, number]; nearPoint: [number, number]; onLine: [number, number]
  }>

  describe.each(ITEMS)('$id', ({ id, all, onWords, nearPoint, onLine, near }) => {
    it('not selected: only the one the pointer is at', () => {
      expect(marks({ at: onWords, on: id })).toEqual([all[0]])
      expect(marks({ at: nearPoint, on: id })).toEqual([near])
      expect(marks({ at: onLine, on: id })).toEqual([])
      expect(marks({ at: nearPoint, on: null })).toEqual([])
      expect(marks(null)).toEqual([])
    })

    it('the only selected item: all of them once, wherever the pointer is', () => {
      expect(marks(null, [id])).toEqual(all)
      for (const at of [onWords, nearPoint, onLine]) {
        expect(marks({ at, on: id }, [id])).toEqual(all)
        expect(marks({ at, on: null }, [id])).toEqual(all)
      }
    })

    it('one of several selected: as if it were not', () => {
      const selection = [id, 't1']
      expect(marks(null, selection)).toEqual([])
      expect(marks({ at: onWords, on: id }, selection)).toEqual([all[0]])
      expect(marks({ at: nearPoint, on: id }, selection)).toEqual([near])
      expect(marks({ at: onLine, on: id }, selection)).toEqual([])
    })

    it('dragged: only the one held', () => {
      for (const held of all) expect(marks(null, [id], held)).toEqual([held])
    })
  })

  it('shows the box as far out as it is drawn, and not further', () => {
    // The number of d1 is 10 mm wide around 20, -10.
    const edge = 25 + GRAB_OUTLINE_PX * SCALE
    expect(marks({ at: [edge - 1e-6, -10], on: 'd1' })).toEqual([number('d1')])
    expect(marks({ at: [edge + 1e-6, -10], on: 'd1' })).toEqual([])
  })

  it('has only the box for words without a leader', () => {
    expect(marks(null, ['t1'])).toEqual([words('t1')])
  })

  it('gives nothing for an item whose shapes are not there yet', () => {
    expect(marks({ at: [0, 0], on: 'fresh' })).toEqual([])
    expect(marks({ at: [0, 0], on: 'fresh' }, ['fresh'])).toEqual([])
  })

  it('leaves a view and its name to the pointer, selected or not', () => {
    for (const selection of [[], ['v1']]) {
      expect(marks(null, selection)).toEqual([])
      expect(marks({ at: [20, 20], on: 'edge' }, selection)).toEqual([{ kind: 'view', id: 'v1' }])
      expect(marks({ at: [20, 60], on: 'label' }, selection)).toEqual([{ kind: 'label', id: 'v1' }])
    }
  })

  it('adds what the pointer is at to the marks of the selected item', () => {
    expect(marks({ at: [20, 20], on: 'edge' }, ['d1'])).toEqual([...D1, { kind: 'view', id: 'v1' }])
    expect(marks({ at: [70, 70], on: 'n1' }, ['d1'])).toEqual([...D1, words('n1')])
  })
})
