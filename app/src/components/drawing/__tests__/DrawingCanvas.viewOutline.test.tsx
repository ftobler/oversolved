// @vitest-environment jsdom
//
// The boxes around whole views: one solid outline 5 mm off the hovered view,
// dashed ones around a dragged view's family. They are canvas overlay, so the
// exported drawing content never holds one.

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

function outlines(container: HTMLElement) {
  return [...container.querySelectorAll('.drawing-view-outline')].map(rect => ({
    view: rect.getAttribute('data-view'),
    box: ['x', 'y', 'width', 'height'].map(name => Number(rect.getAttribute(name))),
    dashed: rect.hasAttribute('stroke-dasharray'),
  }))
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
  it('draws one solid box 5 mm off the hovered view, outside the drawing content', () => {
    const { container } = render(<DrawingCanvas {...props} />)
    const svg = container.querySelector('svg')!
    expect(outlines(container)).toEqual([])

    fireEvent(svg, pointer('pointermove', { clientX: 10, clientY: 10 }))
    expect(outlines(container)).toEqual([{ view: 'v1', box: [95, 45, 50, 40], dashed: false }])
    expect(container.querySelector('.drawing-visible .drawing-view-outline')).toBeNull()
    expect(container.querySelector('.drawing-view-outline')?.getAttribute('pointer-events')).toBe('none')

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

  it('replaces the hover box with dashed family boxes that follow each preview', () => {
    const { container, rerender } = render(<DrawingCanvas {...props} />)
    fireEvent(container.querySelector('svg')!, pointer('pointermove', { clientX: 10, clientY: 10 }))

    rerender(<DrawingCanvas {...props} dragFamily={['v1', 'v2']} />)
    expect(outlines(container)).toEqual([
      { view: 'v1', box: [95, 45, 50, 40], dashed: true },
      { view: 'v2', box: [195, 45, 30, 40], dashed: true },
    ])

    const moved = [GROUPS[0]!, viewGroup('v2', '2', { ...V2, x: 230 })]
    rerender(<DrawingCanvas {...props} groups={moved} dragFamily={['v1', 'v2']} />)
    expect(outlines(container).map(outline => outline.box[0])).toEqual([95, 225])

    rerender(<DrawingCanvas {...props} groups={moved} dragFamily={null} />)
    expect(outlines(container).some(outline => outline.dashed)).toBe(false)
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
