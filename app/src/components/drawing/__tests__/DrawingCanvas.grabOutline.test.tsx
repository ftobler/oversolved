// @vitest-environment jsdom
//
// The one blue outline on the sheet: it shows what a press would drag, a view,
// words or one point, and what a drag holds. It is canvas overlay, so the
// exported drawing content never holds one.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import type { DrawingEngineGroup, DrawingGrabShapes, DrawingPickInfo } from '@/drawing/engine'
import { DrawingCanvas, type DrawingCanvasProps } from '@/components/drawing/DrawingCanvas'

const PAPER: [number, number] = [420, 297]
const RECT = {
  left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}),
} as DOMRect

type Box = { x: number; y: number; width: number; height: number }

// The headless DOM has no layout, so each group carries the box (svg root
// space, y down) a browser would measure for it.
function viewGroup(id: string, rev: string, box: Box): DrawingEngineGroup {
  return {
    key: `view:${id}`,
    rev,
    svg: `<g data-group="view:${id}" data-box='${JSON.stringify(box)}'><line data-pick="e:${id}:a" /><line data-pick="e:${id}:b" /></g>`,
  }
}

const V1: Box = { x: 100, y: 50, width: 40, height: 30 }
const V2: Box = { x: 200, y: 50, width: 20, height: 30 }
const WORDS: DrawingEngineGroup = {
  key: 'annotations:v1',
  rev: '1',
  svg: '<g data-group="annotations:v1"><line data-pick="d:d1"/><line data-pick="n:n1"/><text data-pick="l:v1">Front</text></g>',
}
const GROUPS = [viewGroup('v1', '1', V1), viewGroup('v2', '1', V2), WORDS]

const SHAPES: Record<string, DrawingGrabShapes> = {
  d1: {
    text: { centre: [60, 100], size: [12, 4], angle: 0 },
    points: [{ at: [40, 90], slot: 'a' }, { at: [80, 90], slot: 'b' }],
  },
  n1: { text: { centre: [300, 200], size: [20, 5], angle: 0 }, points: [{ at: [250, 150], slot: 'tip' }] },
  v1: { text: { centre: [120, 40], size: [16, 4], angle: 0 }, points: [] },
}
const INFO: Record<string, DrawingPickInfo> = {
  'd:d1': { kind: 'dimension', feature: 'd1', view: 'v1' },
  'n:n1': { kind: 'note', feature: 'n1' },
  'l:v1': { kind: 'view_label', view: 'v1', at: [120, 40] },
}

const props: DrawingCanvasProps = {
  groups: GROUPS,
  paper: PAPER,
  hovered: null,
  selection: [],
  pickInfo: pick => INFO[pick] ?? { kind: 'edge', view: pick.split(':')[1]! },
  viewAt: () => [120, 200],
  onHover: () => {},
  onPick: () => {},
  grabShapes: id => SHAPES[id] ?? null,
  onViewDragStart: () => {},
  onViewLabelDragStart: () => {},
  onDimensionDragStart: () => {},
  onDimensionEndDragStart: () => {},
  onNoteDragStart: () => {},
}

const rects = (container: HTMLElement) => [...container.querySelectorAll('.drawing-grab-outline')]
const names = (container: HTMLElement) => rects(container).map(rect => rect.getAttribute('data-grab'))

function mmPerPx(container: HTMLElement): number {
  const [, , width] = container.querySelector('svg')!.getAttribute('viewBox')!.split(' ').map(Number)
  return width! / RECT.width
}

// What each outline surrounds: its rectangle without the 5 pixels it stands off.
function outlines(container: HTMLElement) {
  const pad = 5 * mmPerPx(container)
  return rects(container).map(rect => {
    const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(name => Number(rect.getAttribute(name)))
    const box = [x! + pad, y! + pad, w! - 2 * pad, h! - 2 * pad]
    return { name: rect.getAttribute('data-grab'), box: box.map(value => Math.round(value * 1e6) / 1e6) }
  })
}

/** A pointer event at a point of the sheet, y up. */
function at(container: HTMLElement, type: string, [x, y]: [number, number], init: MouseEventInit = {}): MouseEvent {
  const [vx, vy] = container.querySelector('svg')!.getAttribute('viewBox')!.split(' ').map(Number)
  const scale = mmPerPx(container)
  return new MouseEvent(type, {
    bubbles: true, clientX: (x - vx!) / scale, clientY: (PAPER[1] - y - vy!) / scale, ...init,
  })
}

const pickOf = (container: HTMLElement, pick: string) =>
  container.querySelector(`.drawing-visible [data-pick="${pick}"]`)!

const proto = SVGElement.prototype as unknown as { getBBox?: () => Box }
const originalGetBBox = Object.getOwnPropertyDescriptor(proto, 'getBBox')

beforeEach(() => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => RECT)
  Object.defineProperty(proto, 'getBBox', {
    configurable: true,
    writable: true,
    value(this: SVGElement) {
      const box = this.getAttribute('data-box')
      if (box === null) throw new Error('no box')
      return JSON.parse(box) as Box
    },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  if (originalGetBBox) Object.defineProperty(proto, 'getBBox', originalGetBBox)
  else delete proto.getBBox
})

describe('drawing canvas grab outline', () => {
  it('draws one box 5 pixels off the hovered view, outside the drawing content', () => {
    const { container } = render(<DrawingCanvas {...props} />)
    expect(outlines(container)).toEqual([])

    fireEvent(pickOf(container, 'e:v1:a'), at(container, 'pointermove', [120, 220]))
    expect(outlines(container)).toEqual([{ name: 'v1', box: [100, 50, 40, 30] }])
    expect(container.querySelector('.drawing-visible .drawing-grab-outline')).toBeNull()
    expect(container.querySelector('.drawing-hit .drawing-grab-outline')).toBeNull()

    fireEvent.pointerLeave(container.querySelector('svg')!)
    expect(outlines(container)).toEqual([])
  })

  it('outlines the words, or the one point in reach, of what the pointer is on', () => {
    const { container } = render(<DrawingCanvas {...props} />)
    const hover = (pick: string, point: [number, number]) => {
      fireEvent(pickOf(container, pick), at(container, 'pointermove', point))
      return outlines(container)
    }
    expect(hover('d:d1', [60, 90])).toEqual([{ name: 'd1', box: [54, 195, 12, 4] }])
    expect(hover('d:d1', [41, 90])).toEqual([{ name: 'd1:0', box: [40, 207, 0, 0] }])
    expect(hover('d:d1', [79, 90])).toEqual([{ name: 'd1:1', box: [80, 207, 0, 0] }])
    expect(hover('n:n1', [280, 180])).toEqual([{ name: 'n1', box: [290, 94.5, 20, 5] }])
    expect(hover('n:n1', [251, 151])).toEqual([{ name: 'n1:0', box: [250, 147, 0, 0] }])
    expect(hover('l:v1', [120, 40])).toEqual([{ name: 'v1', box: [112, 255, 16, 4] }])
  })

  it('shows a side of the one selected dimension from beside it', () => {
    const { container, rerender } = render(<DrawingCanvas {...props} selection={['d1']} />)
    const svg = container.querySelector('svg')!
    fireEvent(svg, at(container, 'pointermove', [41, 91]))
    expect(names(container)).toEqual(['d1:0'])
    rerender(<DrawingCanvas {...props} selection={[]} />)
    fireEvent(svg, at(container, 'pointermove', [41, 91]))
    expect(names(container)).toEqual([])
  })

  it('shows nothing the page cannot drag', () => {
    const { container } = render(<DrawingCanvas {...props} onViewDragStart={undefined} onDimensionDragStart={undefined} />)
    for (const pick of ['e:v1:a', 'd:d1']) {
      fireEvent(pickOf(container, pick), at(container, 'pointermove', [60, 90]))
      expect(names(container)).toEqual([])
    }
  })

  it.each<[string, Partial<DrawingCanvasProps>]>([
    ['an anchor tool', { onAnchorPick: () => {} }],
    ['text placement', { placingText: true }],
    ['a placement ghost', { ghost: { kind: 'base', size: [40, 25] } }],
  ])('hides during %s, from the moment it starts', (_name, mode) => {
    const { container, rerender } = render(<DrawingCanvas {...props} />)
    const edge = pickOf(container, 'e:v1:a')
    fireEvent(edge, at(container, 'pointermove', [120, 220]))
    expect(names(container)).toEqual(['v1'])
    rerender(<DrawingCanvas {...props} {...mode} toolActive />)
    expect(names(container)).toEqual([])
    fireEvent(edge, at(container, 'pointermove', [121, 220]))
    expect(names(container)).toEqual([])
  })

  it('boxes every dragged view and follows each preview', () => {
    const { container, rerender } = render(<DrawingCanvas {...props} draggedViews={['v1', 'v2']} />)
    expect(outlines(container)).toEqual([
      { name: 'v1', box: [100, 50, 40, 30] },
      { name: 'v2', box: [200, 50, 20, 30] },
    ])

    const moved = [GROUPS[0]!, viewGroup('v2', '2', { ...V2, x: 230 })]
    rerender(<DrawingCanvas {...props} groups={moved} draggedViews={['v1', 'v2']} />)
    expect(outlines(container).map(outline => outline.box[0])).toEqual([100, 230])

    rerender(<DrawingCanvas {...props} groups={moved} draggedViews={null} />)
    expect(outlines(container)).toEqual([])
  })

  it('drops the outline when a press leaves the sheet before it travels', () => {
    const { container } = render(<DrawingCanvas {...props} />)
    const edge = pickOf(container, 'e:v1:a')
    fireEvent(edge, at(container, 'pointermove', [120, 220]))
    fireEvent(edge, at(container, 'pointerdown', [120, 220], { button: 0, buttons: 1 }))
    expect(outlines(container)).toHaveLength(1)
    fireEvent.pointerLeave(container.querySelector('svg')!)
    expect(outlines(container)).toEqual([])
  })

  it('keeps the outline on what a drag holds, until the release', () => {
    const { container } = render(<DrawingCanvas {...props} />)
    const svg = container.querySelector('svg')!
    for (const [pick, from, name] of [
      ['e:v1:a', [120, 220], 'v1'], ['d:d1', [60, 90], 'd1'], ['n:n1', [280, 180], 'n1'], ['n:n1', [251, 151], 'n1:0'],
    ] as Array<[string, [number, number], string]>) {
      fireEvent(pickOf(container, pick), at(container, 'pointerdown', from, { button: 0, buttons: 1 }))
      fireEvent(svg, at(container, 'pointermove', [200, 20], { buttons: 1 }))
      expect(names(container)).toEqual([name])
      fireEvent(svg, at(container, 'pointerup', [200, 20]))
      expect(names(container)).toEqual([])
    }
  })

  it('shows none for a lasso', () => {
    const { container } = render(<DrawingCanvas {...props} />)
    const svg = container.querySelector('svg')!
    fireEvent(svg, at(container, 'pointerdown', [200, 20], { button: 0, buttons: 1 }))
    fireEvent(svg, at(container, 'pointermove', [120, 220], { buttons: 1 }))
    expect(names(container)).toEqual([])
  })
})

describe('drawing canvas side drag', () => {
  function sideCanvas(extra: Partial<DrawingCanvasProps> = {}) {
    const spies = {
      onDimensionDragStart: vi.fn(),
      onDimensionEndDragStart: vi.fn(),
      onDimensionEndDragMove: vi.fn(),
      onDimensionEndDragEnd: vi.fn(),
      onPick: vi.fn(),
      onBackgroundPick: vi.fn(),
    }
    const { container } = render(<DrawingCanvas {...props} {...spies} {...extra} />)
    return { container, svg: container.querySelector('svg')!, spies }
  }

  it('reports the side, the pointer and the pick, with a circle at the pointer', () => {
    const { container, svg, spies } = sideCanvas()
    fireEvent(pickOf(container, 'd:d1'), at(container, 'pointerdown', [81, 90], { button: 0, buttons: 1 }))
    expect(spies.onDimensionEndDragStart).not.toHaveBeenCalled()
    // The hit test finds the edge under the captured pointer.
    const edge = pickOf(container, 'e:v2:a')
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => edge })
    try {
      fireEvent(svg, at(container, 'pointermove', [210, 230], { buttons: 1 }))
      expect(outlines(container)).toEqual([{ name: 'd1:1', box: [210, 67, 0, 0] }])
      fireEvent(svg, at(container, 'pointerup', [212, 230]))
    } finally {
      Reflect.deleteProperty(document, 'elementFromPoint')
    }
    expect(spies.onDimensionEndDragStart).toHaveBeenCalledExactlyOnceWith('d1', SHAPES.d1!.points[1])
    const [pick, point] = spies.onDimensionEndDragMove.mock.calls.at(-1) as [string, [number, number]]
    expect(pick).toBe('e:v2:a')
    expect(point[0]).toBeCloseTo(212, 6)
    expect(point[1]).toBeCloseTo(230, 6)
    expect(spies.onDimensionEndDragEnd).toHaveBeenCalledExactlyOnceWith(true)
    expect(spies.onDimensionDragStart).not.toHaveBeenCalled()
    expect(outlines(container)).toEqual([])
  })

  it('stays an ordinary click without travel', () => {
    const { container, svg, spies } = sideCanvas({ selection: ['d1'] })
    const click = (target: Element) => {
      fireEvent(target, at(container, 'pointerdown', [81, 90], { button: 0, buttons: 1 }))
      fireEvent(target, at(container, 'pointerup', [81, 90]))
    }
    click(pickOf(container, 'd:d1'))
    expect(spies.onPick.mock.lastCall![0]).toBe('d:d1')
    // The selected dimension's side reaches over the view's edge and the paper.
    click(pickOf(container, 'e:v1:a'))
    expect(spies.onPick.mock.lastCall![0]).toBe('e:v1:a')
    expect(spies.onBackgroundPick).not.toHaveBeenCalled()
    click(svg)
    expect(spies.onBackgroundPick).toHaveBeenCalledTimes(1)
    expect(spies.onDimensionEndDragStart).not.toHaveBeenCalled()
  })
})
