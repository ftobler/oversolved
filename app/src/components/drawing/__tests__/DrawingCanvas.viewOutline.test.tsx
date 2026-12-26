// @vitest-environment jsdom
//
// The grab outline around whole views: one around the hovered view, one around
// each dragged view. They are canvas overlay, so the exported drawing content
// never holds one.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import type { DrawingEngineGroup, DrawingPickInfo } from '@/drawing/engine'
import { DrawingCanvas } from '@/components/drawing/DrawingCanvas'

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
const GROUPS = [viewGroup('v1', '1', V1), viewGroup('v2', '1', V2)]

const props: Parameters<typeof DrawingCanvas>[0] = {
  groups: GROUPS,
  paper: PAPER,
  hovered: null,
  selection: [],
  pickInfo: (pick): DrawingPickInfo => ({ kind: 'edge', view: pick.split(':')[1]! }),
  viewAt: () => [120, 200],
  onHover: () => {},
  onPick: () => {},
  viewUnder: () => 'v1',
}

// What each outline surrounds: its rectangle without the 5 pixels it stands off.
function outlines(container: HTMLElement) {
  const [, , width] = container.querySelector('svg')!.getAttribute('viewBox')!.split(' ').map(Number)
  const pad = 5 * width! / RECT.width
  return [...container.querySelectorAll('.drawing-grab-outline')].map(rect => {
    const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(name => Number(rect.getAttribute(name)))
    const box = [x! + pad, y! + pad, w! - 2 * pad, h! - 2 * pad]
    return { view: rect.getAttribute('data-grab'), box: box.map(value => Math.round(value * 1e6) / 1e6) }
  })
}

function pointer(type: string, init: MouseEventInit = {}): MouseEvent {
  return new MouseEvent(type, { bubbles: true, ...init })
}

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

describe('drawing canvas view outline', () => {
  it('draws one box 5 pixels off the hovered view, outside the drawing content', () => {
    const { container } = render(<DrawingCanvas {...props} />)
    const svg = container.querySelector('svg')!
    expect(outlines(container)).toEqual([])

    fireEvent(svg, pointer('pointermove', { clientX: 10, clientY: 10 }))
    expect(outlines(container)).toEqual([{ view: 'v1', box: [100, 50, 40, 30] }])
    expect(container.querySelector('.drawing-visible .drawing-grab-outline')).toBeNull()

    fireEvent.pointerLeave(svg)
    expect(outlines(container)).toEqual([])
  })

  it('asks with the pick and sheet point, and draws nothing outside every view', () => {
    const viewUnder = vi.fn<(pick: string | null, at: [number, number]) => string | null>(
      pick => pick === null ? null : 'v2',
    )
    const { container } = render(<DrawingCanvas {...props} viewUnder={viewUnder} />)
    const edge = container.querySelector('.drawing-visible [data-pick="e:v2:a"]')!
    fireEvent(edge, pointer('pointermove', { clientX: 10, clientY: 10 }))
    expect(viewUnder.mock.lastCall![0]).toBe('e:v2:a')
    expect(viewUnder.mock.lastCall![1].every(Number.isFinite)).toBe(true)
    expect(outlines(container).map(outline => outline.view)).toEqual(['v2'])

    fireEvent(container.querySelector('svg')!, pointer('pointermove', { clientX: 20, clientY: 10 }))
    expect(outlines(container)).toEqual([])
  })

  it.each([
    ['an anchor tool', { onAnchorPick: () => {} }],
    ['text placement', { placingText: true }],
    ['a placement ghost', { ghost: { kind: 'base' as const, size: [40, 25] as [number, number] } }],
  ])('keeps the box during %s', (_name, mode) => {
    const { container } = render(<DrawingCanvas {...props} {...mode} />)
    fireEvent(container.querySelector('svg')!, pointer('pointermove', { clientX: 10, clientY: 10 }))
    expect(outlines(container).map(outline => outline.view)).toEqual(['v1'])
  })

  it('boxes every dragged view and follows each preview', () => {
    const { container, rerender } = render(<DrawingCanvas {...props} draggedViews={['v1', 'v2']} />)
    expect(outlines(container)).toEqual([
      { view: 'v1', box: [100, 50, 40, 30] },
      { view: 'v2', box: [200, 50, 20, 30] },
    ])

    const moved = [GROUPS[0]!, viewGroup('v2', '2', { ...V2, x: 230 })]
    rerender(<DrawingCanvas {...props} groups={moved} draggedViews={['v1', 'v2']} />)
    expect(outlines(container).map(outline => outline.box[0])).toEqual([100, 230])

    rerender(<DrawingCanvas {...props} groups={moved} draggedViews={null} />)
    expect(outlines(container)).toEqual([])
  })

  it('drops the hover box when a press leaves the sheet before it travels', () => {
    const { container } = render(<DrawingCanvas {...props} onViewDragStart={() => {}} />)
    const edge = container.querySelector('.drawing-visible [data-pick="e:v1:a"]')!
    fireEvent(edge, pointer('pointermove', { clientX: 10, clientY: 10 }))
    fireEvent(edge, pointer('pointerdown', { button: 0, clientX: 10, clientY: 10, buttons: 1 }))
    expect(outlines(container)).toHaveLength(1)
    fireEvent.pointerLeave(container.querySelector('svg')!)
    expect(outlines(container)).toEqual([])
  })

  it('drops the hover box when a drag or a lasso starts', () => {
    const { container } = render(
      <DrawingCanvas {...props} onViewDragStart={() => {}} onViewDragMove={() => {}} onViewDragEnd={() => {}} />,
    )
    const svg = container.querySelector('svg')!
    const edge = container.querySelector('.drawing-visible [data-pick="e:v1:a"]')!
    for (const target of [edge, svg]) {
      fireEvent(target, pointer('pointermove', { clientX: 10, clientY: 10 }))
      expect(outlines(container)).toHaveLength(1)
      fireEvent(target, pointer('pointerdown', { button: 0, clientX: 10, clientY: 10, buttons: 1 }))
      fireEvent(svg, pointer('pointermove', { clientX: 60, clientY: 10, buttons: 1 }))
      expect(outlines(container)).toEqual([])
      fireEvent(svg, pointer('pointerup', { clientX: 60, clientY: 10 }))
    }
  })
})
