// @vitest-environment jsdom
//
// The outlines on the sheet: what a press would drag, a view, words or one
// point, every mark of the one selected annotation, and what a drag holds. They
// are canvas overlay, so the exported drawing content never holds one.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import type { DrawingEngineGroup, DrawingGrabShapes, DrawingPickInfo } from '@/drawing/engine'
import { DrawingCanvas, type DrawingCanvasProps } from '@/components/drawing/DrawingCanvas'
import { GRAB_REACH_PX } from '@/components/drawing/grab'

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
  svg: '<g data-group="annotations:v1"><line data-pick="d:d1"/><line data-pick="n:n1"/><text data-pick="l:v1">Front</text><circle data-pick="dc:v2"/><text data-pick="dl:v2">A</text></g>',
}
const GROUPS = [viewGroup('v1', '1', V1), viewGroup('v2', '1', V2), WORDS]

const SHAPES: Record<string, DrawingGrabShapes> = {
  d1: {
    text: { centre: [60, 100], size: [12, 4], angle: 0 },
    points: [{ at: [40, 90], slot: 'a' }, { at: [80, 90], slot: 'b' }],
  },
  n1: { text: { centre: [300, 200], size: [20, 5], angle: 0 }, points: [{ at: [250, 150], slot: 'tip' }] },
  v1: { text: { centre: [120, 40], size: [16, 4], angle: 0 }, points: [] },
  // The view's own id names its title, so the label goes by its pick.
  v2: { text: { centre: [210, 260], size: [14, 4], angle: 0 }, points: [] },
  'dl:v2': { text: { centre: [150, 150], size: [4, 5], angle: 0 }, points: [] },
}
const INFO: Record<string, DrawingPickInfo> = {
  'd:d1': { kind: 'dimension', feature: 'd1', view: 'v1' },
  'n:n1': { kind: 'note', feature: 'n1' },
  'l:v1': { kind: 'view_label', view: 'v1', at: [120, 40] },
  'dc:v2': { kind: 'detail_circle', view: 'v2', at: [130, 140], radius: 8 },
  'dl:v2': { kind: 'detail_label', view: 'v2', at: [150, 150] },
}

const props: DrawingCanvasProps = {
  groups: GROUPS,
  paper: PAPER,
  hovered: null,
  selection: [],
  pickInfo: pick => INFO[pick] ?? (pick.startsWith('e:') ? { kind: 'edge', view: pick.split(':')[1]! } : null),
  viewAt: () => [120, 200],
  onHover: () => {},
  onPick: () => {},
  grabShapes: id => SHAPES[id] ?? null,
  onViewDragStart: () => {},
  onViewLabelDragStart: () => {},
  onDetailLabelDragStart: () => {},
  onDimensionDragStart: () => {},
  onDimensionEndDragStart: () => {},
  onNoteDragStart: () => {},
}

const rects = (container: HTMLElement) => [...container.querySelectorAll('.drawing-grab-outline')]
const names = (container: HTMLElement) => rects(container).map(rect => rect.getAttribute('data-grab'))
const colours = (container: HTMLElement) =>
  rects(container).map(rect => [rect.getAttribute('data-grab'), rect.getAttribute('stroke')])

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
    expect(hover('d:d1', [60, 90])).toEqual([])
    expect(hover('d:d1', [60, 100])).toEqual([{ name: 'd1', box: [54, 195, 12, 4] }])
    expect(hover('d:d1', [41, 90])).toEqual([{ name: 'd1:0', box: [40, 207, 0, 0] }])
    expect(hover('d:d1', [79, 90])).toEqual([{ name: 'd1:1', box: [80, 207, 0, 0] }])
    expect(hover('n:n1', [280, 180])).toEqual([])
    expect(hover('n:n1', [300, 200])).toEqual([{ name: 'n1', box: [290, 94.5, 20, 5] }])
    expect(hover('n:n1', [251, 151])).toEqual([{ name: 'n1:0', box: [250, 147, 0, 0] }])
    expect(hover('l:v1', [120, 40])).toEqual([{ name: 'v1', box: [112, 255, 16, 4] }])
  })

  it.each([['d1', ['d1', 'd1:0', 'd1:1']], ['n1', ['n1', 'n1:0']]])(
    'shows every mark of %s while it alone is selected, with the pointer off the sheet', (id, all) => {
      const { container, rerender } = render(<DrawingCanvas {...props} selection={[id]} />)
      expect(names(container)).toEqual(all)
      rerender(<DrawingCanvas {...props} selection={[]} />)
      expect(names(container)).toEqual([])
      rerender(<DrawingCanvas {...props} selection={['d1', 'n1']} />)
      expect(names(container)).toEqual([])
    })

  it('marks a dimension and a note in the selection colour, a view and its name in the hover colour', () => {
    const { container, rerender } = render(<DrawingCanvas {...props} />)
    const hover = (pick: string, point: [number, number]) => {
      fireEvent(pickOf(container, pick), at(container, 'pointermove', point))
      return colours(container)
    }
    expect(hover('d:d1', [60, 100])).toEqual([['d1', 'var(--pick)']])
    expect(hover('d:d1', [41, 90])).toEqual([['d1:0', 'var(--pick)']])
    expect(hover('n:n1', [300, 200])).toEqual([['n1', 'var(--pick)']])
    expect(hover('n:n1', [251, 151])).toEqual([['n1:0', 'var(--pick)']])
    expect(hover('l:v1', [120, 40])).toEqual([['v1', 'var(--hover-ink)']])
    rerender(<DrawingCanvas {...props} selection={['d1']} />)
    expect(hover('e:v1:a', [120, 220])).toEqual([
      ['v1', 'var(--hover-ink)'], ['d1', 'var(--pick)'], ['d1:0', 'var(--pick)'], ['d1:1', 'var(--pick)'],
    ])
  })

  it('outlines the label beside a detail\'s circle and drags it by its middle, not the circle', () => {
    const spies = {
      onDetailLabelDragStart: vi.fn(),
      onDetailLabelDragMove: vi.fn(),
      onDetailLabelDragEnd: vi.fn(),
      onDetailCircleDragStart: vi.fn(),
    }
    const { container } = render(<DrawingCanvas {...props} {...spies} />)
    const svg = container.querySelector('svg')!
    fireEvent(pickOf(container, 'dl:v2'), at(container, 'pointermove', [151, 149]))
    expect(outlines(container)).toEqual([{ name: 'dl:v2', box: [148, 144.5, 4, 5] }])
    expect(colours(container)).toEqual([['dl:v2', 'var(--hover-ink)']])

    fireEvent(pickOf(container, 'dl:v2'), at(container, 'pointerdown', [151, 149], { button: 0, buttons: 1 }))
    fireEvent(svg, at(container, 'pointermove', [171, 159], { buttons: 1 }))
    fireEvent(svg, at(container, 'pointerup', [171, 159]))
    expect(spies.onDetailLabelDragStart).toHaveBeenCalledExactlyOnceWith('v2')
    const [to] = spies.onDetailLabelDragMove.mock.calls.at(-1) as [[number, number]]
    expect(to[0]).toBeCloseTo(170, 6)
    expect(to[1]).toBeCloseTo(160, 6)
    expect(spies.onDetailLabelDragEnd).toHaveBeenCalledExactlyOnceWith(true)
    expect(spies.onDetailCircleDragStart).not.toHaveBeenCalled()
  })

  it('outlines and drags a section label alone while its line drags by its stroke and arrows', () => {
    const spies = {
      onSectionLabelDragStart: vi.fn(),
      onSectionLabelDragMove: vi.fn(),
      onSectionLabelDragEnd: vi.fn(),
      onSectionLineDragStart: vi.fn(),
      onSectionLineDragMove: vi.fn(),
      onSectionLineDragEnd: vi.fn(),
    }
    const info: Record<string, DrawingPickInfo> = {
      'cl:v3': { kind: 'section_line', view: 'v3', at: [100, 150] },
      'sl:v3:start': { kind: 'section_label', view: 'v3', end: 'start', at: [100, 140] },
      'sl:v3:end': { kind: 'section_label', view: 'v3', end: 'end', at: [100, 160] },
    }
    const shapes: Record<string, DrawingGrabShapes> = {
      'sl:v3:start': { text: { centre: [100, 140], size: [4, 5], angle: 0 }, points: [] },
      'sl:v3:end': { text: { centre: [100, 160], size: [4, 5], angle: 0 }, points: [] },
    }
    const groups: DrawingEngineGroup[] = [{
      key: 'annotations:v1',
      rev: '1',
      svg: '<g data-group="annotations:v1"><line data-pick="cl:v3"/><polygon data-pick="cl:v3"/><text data-pick="sl:v3:start">A&apos;</text><text data-pick="sl:v3:end">A</text></g>',
    }]
    const { container } = render(
      <DrawingCanvas
        {...props}
        groups={groups}
        pickInfo={pick => info[pick] ?? null}
        grabShapes={id => shapes[id] ?? null}
        {...spies}
      />,
    )
    const svg = container.querySelector('svg')!
    fireEvent(pickOf(container, 'sl:v3:start'), at(container, 'pointermove', [101, 139]))
    expect(outlines(container)).toEqual([{ name: 'sl:v3:start', box: [98, 154.5, 4, 5] }])
    expect(colours(container)).toEqual([['sl:v3:start', 'var(--hover-ink)']])

    fireEvent(pickOf(container, 'sl:v3:start'), at(container, 'pointerdown', [101, 139], { button: 0, buttons: 1 }))
    fireEvent(svg, at(container, 'pointermove', [121, 129], { buttons: 1 }))
    fireEvent(svg, at(container, 'pointerup', [121, 129]))
    expect(spies.onSectionLabelDragStart).toHaveBeenCalledExactlyOnceWith('v3', 'start')
    const [moved] = spies.onSectionLabelDragMove.mock.calls.at(-1) as [[number, number]]
    expect(moved[0]).toBeCloseTo(120, 6)
    expect(moved[1]).toBeCloseTo(130, 6)
    expect(spies.onSectionLabelDragEnd).toHaveBeenCalledExactlyOnceWith(true)
    expect(spies.onSectionLineDragStart).not.toHaveBeenCalled()

    const [stroke, arrow] = [...container.querySelectorAll('.drawing-visible [data-pick="cl:v3"]')]
    for (const part of [stroke!, arrow!]) {
      fireEvent(part, at(container, 'pointerdown', [100, 150], { button: 0, buttons: 1 }))
      fireEvent(svg, at(container, 'pointermove', [110, 150], { buttons: 1 }))
      fireEvent(svg, at(container, 'pointerup', [110, 150]))
    }
    expect(spies.onSectionLineDragStart).toHaveBeenCalledTimes(2)
  })

  it('starts the number drag from the line away from the number, and shows its box from then on', () => {
    const onDimensionDragStart = vi.fn()
    const { container } = render(<DrawingCanvas {...props} onDimensionDragStart={onDimensionDragStart} />)
    fireEvent(pickOf(container, 'd:d1'), at(container, 'pointerdown', [60, 90], { button: 0, buttons: 1 }))
    expect(names(container)).toEqual([])
    fireEvent(container.querySelector('svg')!, at(container, 'pointermove', [60, 70], { buttons: 1 }))
    expect(onDimensionDragStart.mock.calls.map(([id]) => id as string)).toEqual(['d1'])
    expect(names(container)).toEqual(['d1'])
  })

  it('moves the marks of the selected dimension with its shapes', () => {
    const { container, rerender } = render(<DrawingCanvas {...props} selection={['d1']} />)
    const moved = { ...SHAPES.d1!, text: { ...SHAPES.d1!.text, centre: [60, 120] as [number, number] } }
    rerender(<DrawingCanvas {...props} selection={['d1']} grabShapes={() => moved} />)
    expect(outlines(container)[0]).toEqual({ name: 'd1', box: [54, 175, 12, 4] })
  })

  // The pointer rests while what it means changes under it.
  it.each<[string, DrawingCanvasProps['selection'], DrawingCanvasProps['selection'], string]>([
    ['a view instead of the dimension', ['d1'], ['v1'], 'v1'],
    ['nothing any more', ['d1'], [], 'v1'],
    ['the dimension', [], ['d1'], 'd1:0'],
  ])('follows a selection that becomes %s, as the press does', (_name, before, after, name) => {
    const shown = (selection: DrawingCanvasProps['selection']) =>
      selection[0] === 'd1' ? ['d1', 'd1:0', 'd1:1'] : ['v1']
    const onViewDragStart = vi.fn()
    const onDimensionEndDragStart = vi.fn()
    const drags = { onViewDragStart, onDimensionEndDragStart }
    const { container, rerender } = render(<DrawingCanvas {...props} {...drags} selection={before} />)
    const edge = pickOf(container, 'e:v1:a')
    fireEvent(edge, at(container, 'pointermove', [41, 91]))
    expect(names(container)).toEqual(shown(before))
    rerender(<DrawingCanvas {...props} {...drags} selection={after} />)
    expect(names(container)).toEqual(shown(after))

    fireEvent(edge, at(container, 'pointerdown', [41, 91], { button: 0, buttons: 1 }))
    fireEvent(container.querySelector('svg')!, at(container, 'pointermove', [90, 91], { buttons: 1 }))
    expect(names(container)).toEqual([name])
    expect(onViewDragStart).toHaveBeenCalledTimes(name === 'v1' ? 1 : 0)
    expect(onDimensionEndDragStart).toHaveBeenCalledTimes(name === 'v1' ? 0 : 1)
  })

  it('follows a wheel zoom that brings a side out of reach', () => {
    const { container } = render(<DrawingCanvas {...props} />)
    const svg = container.querySelector('svg')!
    const point: [number, number] = [43, 90]
    fireEvent(pickOf(container, 'd:d1'), at(container, 'pointermove', point))
    expect(names(container)).toEqual(['d1:0'])
    const { clientX, clientY } = at(container, 'wheel', point)
    fireEvent(svg, new WheelEvent('wheel', { bubbles: true, clientX, clientY, deltaY: -2000 }))
    expect(GRAB_REACH_PX * mmPerPx(container)).toBeLessThan(3)
    expect(names(container)).toEqual([])
  })

  it('forgets where the pointer was when the sheet is fitted anew', () => {
    const { container, rerender } = render(<DrawingCanvas {...props} />)
    fireEvent(pickOf(container, 'e:v1:a'), at(container, 'pointermove', [120, 220]))
    expect(names(container)).toEqual(['v1'])
    rerender(<DrawingCanvas {...props} paper={[297, 210]} />)
    expect(names(container)).toEqual([])
  })

  it('shows nothing the page cannot drag', () => {
    const fixed = { ...props, onViewDragStart: undefined, onDimensionDragStart: undefined }
    const { container, rerender } = render(<DrawingCanvas {...fixed} />)
    for (const pick of ['e:v1:a', 'd:d1']) {
      fireEvent(pickOf(container, pick), at(container, 'pointermove', [60, 100]))
      expect(names(container)).toEqual([])
    }
    rerender(<DrawingCanvas {...fixed} selection={['d1']} />)
    expect(names(container)).toEqual(['d1:0', 'd1:1'])
  })

  it.each<[string, Partial<DrawingCanvasProps>]>([
    ['an anchor tool', { onAnchorPick: () => {} }],
    ['text placement', { placingText: true }],
    ['a placement ghost', { ghost: { kind: 'base', size: [40, 25] } }],
  ])('hides during %s, from the moment it starts', (_name, mode) => {
    const { container, rerender } = render(<DrawingCanvas {...props} selection={['d1']} />)
    const edge = pickOf(container, 'e:v1:a')
    fireEvent(edge, at(container, 'pointermove', [120, 220]))
    expect(names(container)).toEqual(['v1', 'd1', 'd1:0', 'd1:1'])
    rerender(<DrawingCanvas {...props} selection={['d1']} {...mode} toolActive />)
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

  it.each([['a side', 'd:d1', [81, 90]], ['a tip', 'n:n1', [251, 151]]] as Array<[string, string, [number, number]]>)(
    'sees through the marks of child views and every title while %s looks for its element', (_name, pick, from) => {
      const { container, svg } = sideCanvas()
      const style = () => container.querySelector('svg style')!.textContent!
      const aside = (mark: string) =>
        style().includes(`.drawing-hit [data-pick^="${mark}:"][data-pick], .drawing-visible [data-pick^="${mark}:"] { pointer-events: none !important; }`)
      const all = () => ['cl', 'dc', 'dl', 'lc', 'vl'].map(aside)
      expect(all()).toEqual([false, false, false, false, false])
      fireEvent(pickOf(container, pick), at(container, 'pointerdown', from, { button: 0, buttons: 1 }))
      fireEvent(svg, at(container, 'pointermove', [210, 230], { buttons: 1 }))
      expect(all()).toEqual([true, true, true, true, true])
      fireEvent(svg, at(container, 'pointerup', [210, 230]))
      expect(all()).toEqual([false, false, false, false, false])
    })

  it.each([['a side', 'd:d1', [81, 90]], ['a tip', 'n:n1', [251, 151]]] as Array<[string, string, [number, number]]>)(
    'lights only the element %s would land on, not the one it was pressed on', (_name, pick, from) => {
      const { container, svg } = sideCanvas({ hovered: 'e:v1:a', selection: [pick.slice(2)] })
      const style = () => container.querySelector('svg style')!.textContent!
      expect(style()).toContain('[data-pick="e:v1:a"]')
      fireEvent(pickOf(container, 'e:v1:a'), at(container, 'pointerdown', from, { button: 0, buttons: 1 }))
      fireEvent(svg, at(container, 'pointermove', [210, 230], { buttons: 1 }))
      expect(style()).not.toContain('[data-pick="e:v1:a"]')
      expect(style()).not.toContain('var(--hover-ink)')
    })

  it('is abandoned by a second finger, without a commit', () => {
    const { container, svg, spies } = sideCanvas()
    const touch = (type: string, point: [number, number], pointerId: number) => {
      const event = at(container, type, point, { button: 0, buttons: 1 })
      Object.defineProperty(event, 'pointerId', { value: pointerId })
      return event
    }
    fireEvent(pickOf(container, 'd:d1'), touch('pointerdown', [81, 90], 1))
    fireEvent(svg, touch('pointermove', [210, 230], 1))
    expect(names(container)).toEqual(['d1:1'])
    fireEvent(svg, touch('pointerdown', [150, 100], 2))
    expect(spies.onDimensionEndDragEnd).toHaveBeenCalledExactlyOnceWith(false)
    expect(names(container)).toEqual([])
    fireEvent(svg, touch('pointerup', [210, 230], 1))
    fireEvent(svg, touch('pointerup', [150, 100], 2))
    expect(spies.onDimensionEndDragEnd).toHaveBeenCalledTimes(1)
    expect(spies.onPick).not.toHaveBeenCalled()
  })

  it('adds to the selection on a ctrl-click without travel', () => {
    const { container, spies } = sideCanvas({ selection: ['v2'] })
    const target = pickOf(container, 'd:d1')
    fireEvent(target, at(container, 'pointerdown', [81, 90], { button: 0, buttons: 1, ctrlKey: true }))
    fireEvent(target, at(container, 'pointerup', [81, 90], { ctrlKey: true }))
    expect(spies.onPick).toHaveBeenCalledExactlyOnceWith('d:d1', INFO['d:d1'], true)
    expect(spies.onDimensionEndDragStart).not.toHaveBeenCalled()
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
