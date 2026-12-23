// @vitest-environment jsdom
//
// A press on a note opens a note drag, never a view drag: the canvas reports
// the sheet-space delta from the press and the page owns the preview.

import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import type { DrawingPickInfo } from '@/drawing/engine'
import { DrawingCanvas, type DrawingCanvasHandle, type DrawingCanvasProps, type NoteDragMove } from '@/components/drawing/DrawingCanvas'

const RECT = {
  left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}),
} as DOMRect

interface MatrixLike {
  a: number
  b: number
  c: number
  d: number
  e: number
  f: number
  inverse(): MatrixLike
}

function viewBoxOf(svg: Element): { x: number; y: number; w: number; h: number } {
  const parts = (svg.getAttribute('viewBox') ?? '').trim().split(/\s+/).map(Number)
  return { x: parts[0]!, y: parts[1]!, w: parts[2]!, h: parts[3]! }
}

function pointer(type: string, init: MouseEventInit): MouseEvent {
  return new MouseEvent(type, { bubbles: true, ...init })
}

function stubScreenCTM(svg: SVGSVGElement): void {
  Object.defineProperty(svg, 'createSVGPoint', {
    configurable: true,
    value: () => ({
      x: 0,
      y: 0,
      matrixTransform(matrix: MatrixLike) {
        return {
          x: matrix.a * this.x + matrix.c * this.y + matrix.e,
          y: matrix.b * this.x + matrix.d * this.y + matrix.f,
        }
      },
    }),
  })
  Object.defineProperty(svg, 'getScreenCTM', {
    configurable: true,
    value: (): MatrixLike => {
      const vb = viewBoxOf(svg)
      const sx = RECT.width / vb.w
      const sy = RECT.height / vb.h
      const e = -vb.x * sx
      const f = -vb.y * sy
      return {
        a: sx, b: 0, c: 0, d: sy, e, f,
        inverse() {
          return { a: 1 / sx, b: 0, c: 0, d: 1 / sy, e: -e / sx, f: -f / sy, inverse: () => this }
        },
      }
    },
  })
}

const INFO: Record<string, DrawingPickInfo> = {
  'n:n1': { kind: 'note', feature: 'n1' },
  'n:n1:tip': { kind: 'note_tip', feature: 'n1' },
}

function renderCanvas(hovered: string | null = null, extra: Partial<DrawingCanvasProps> = {}) {
  const handlers = {
    onNoteDragStart: vi.fn(),
    onNoteDragMove: vi.fn(),
    onNoteDragEnd: vi.fn(),
    onViewDragStart: vi.fn(),
    onViewDragMove: vi.fn(),
    onViewDragEnd: vi.fn(),
    onPick: vi.fn(),
  }
  const ref = createRef<DrawingCanvasHandle>()
  const utils = render(
    <DrawingCanvas
      ref={ref}
      groups={[{ key: 'annotations:v1', rev: '1', svg: '<g data-group="annotations:v1"><text data-pick="n:n1">N</text><circle data-pick="n:n1:tip" pointer-events="all"/><line data-pick="e:v1:q"/></g>' }]}
      paper={[420, 297]}
      hovered={hovered}
      selection={[]}
      pickInfo={pick => INFO[pick] ?? null}
      viewAt={() => null}
      onHover={() => {}}
      {...handlers}
      {...extra}
    />,
  )
  const svg = utils.container.querySelector<SVGSVGElement>('svg')!
  stubScreenCTM(svg)
  const note = utils.container.querySelector<SVGElement>('[data-pick="n:n1"]')!
  return { ...handlers, svg, note, ref }
}

beforeEach(() => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => RECT)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('drawing canvas note drag', () => {
  it('opens a note drag, reports the sheet delta and never starts a view drag', () => {
    const h = renderCanvas()
    const vb = viewBoxOf(h.svg)
    const pxPerMm = RECT.width / vb.w
    fireEvent(h.note, pointer('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    expect(h.onNoteDragStart).not.toHaveBeenCalled()
    fireEvent(h.svg, pointer('pointermove', { clientX: 100 + 10 * pxPerMm, clientY: 100 + 5 * (RECT.height / vb.h), buttons: 1 }))
    expect(h.onNoteDragStart).toHaveBeenCalledWith('n1', 'text')
    const { delta, pick } = h.onNoteDragMove.mock.calls.at(-1)![0] as NoteDragMove
    expect(pick).toBeNull()
    expect(delta[0]).toBeCloseTo(10, 6)
    expect(Math.abs(delta[1])).toBeCloseTo(5, 6)
    fireEvent(h.svg, pointer('pointerup', { clientX: 100 + 10 * pxPerMm, clientY: 100 }))
    expect(h.onNoteDragEnd).toHaveBeenCalledWith(true)
    expect(h.onViewDragStart).not.toHaveBeenCalled()
    expect(h.onViewDragMove).not.toHaveBeenCalled()
    expect(h.onViewDragEnd).not.toHaveBeenCalled()
  })

  it('drags a leader tip on its own, reporting the element under the pointer and Alt', () => {
    const h = renderCanvas()
    const tip = h.svg.querySelector<SVGElement>('[data-pick="n:n1:tip"]')!
    const edge = h.svg.querySelector<SVGElement>('[data-pick="e:v1:q"]')!
    fireEvent(tip, pointer('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    // The captured move is retargeted to the svg; the hit test still sees the edge.
    const hitTest = vi.fn(() => edge)
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hitTest })
    try {
      fireEvent(h.svg, pointer('pointermove', { clientX: 160, clientY: 100, buttons: 1, altKey: true }))
    } finally {
      Reflect.deleteProperty(document, 'elementFromPoint')
    }
    expect(h.onNoteDragStart).toHaveBeenCalledWith('n1', 'tip')
    expect(hitTest).toHaveBeenCalledWith(160, 100)
    expect(h.onNoteDragMove).toHaveBeenLastCalledWith(expect.objectContaining({ pick: 'e:v1:q', alt: true }))
    fireEvent(h.svg, pointer('pointerup', { clientX: 160, clientY: 100 }))
    expect(h.onNoteDragEnd).toHaveBeenCalledWith(true)
    expect(h.onViewDragStart).not.toHaveBeenCalled()
  })

  it('lights the note while its unpainted tip is hovered', () => {
    const { svg } = renderCanvas('n:n1:tip')
    expect(svg.querySelector('style')?.textContent)
      .toContain('.drawing-visible [data-pick="n:n1"][fill="currentColor"] { fill: var(--hover-ink) !important; }')
  })

  it.each([
    ['a tool collects picks', { onAnchorPick: () => {} }, true],
    ['another note tip is dragged', { passThroughPicks: ['n:n2', 'n:n2:tip'] }, true],
    ['nothing looks for an element', {}, false],
  ])('steps every tip aside only while an element is looked for: %s', (_name, extra, aside) => {
    const { svg } = renderCanvas(null, extra)
    const style = svg.querySelector('style')?.textContent ?? ''
    expect(style.includes('.drawing-hit [data-pick^="n:"][data-pick$=":tip"]')).toBe(aside)
  })

  it('reads Alt at the release of a tip drag', () => {
    const h = renderCanvas()
    const tip = h.svg.querySelector<SVGElement>('[data-pick="n:n1:tip"]')!
    fireEvent(tip, pointer('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(h.svg, pointer('pointermove', { clientX: 160, clientY: 100, buttons: 1 }))
    expect(h.onNoteDragMove).toHaveBeenLastCalledWith(expect.objectContaining({ alt: false }))
    fireEvent(h.svg, pointer('pointerup', { clientX: 160, clientY: 100, altKey: true }))
    expect(h.onNoteDragMove).toHaveBeenLastCalledWith(expect.objectContaining({ alt: true }))
    expect(h.onNoteDragEnd).toHaveBeenCalledWith(true)
  })

  it('hits a sheet note over the view it overlaps', () => {
    const { svg } = renderCanvas(null, {
      groups: ['sheet:s1', 'view:v1'].map(key => ({ key, rev: '1', svg: `<g data-group="${key}"></g>` })),
    })
    const order = [...svg.querySelectorAll('.drawing-hit [data-group]')].map(node => node.getAttribute('data-group'))
    expect(order).toEqual(['view:v1', 'sheet:s1'])
  })

  it('selects a note pressed and released within the drag threshold', () => {
    const h = renderCanvas()
    fireEvent(h.note, pointer('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(h.note, pointer('pointerup', { clientX: 101, clientY: 100 }))
    expect(h.onNoteDragStart).not.toHaveBeenCalled()
    expect(h.onPick).toHaveBeenCalledWith('n:n1', INFO['n:n1'])
  })

  it('abandons the drag through cancelGesture without a commit', () => {
    const h = renderCanvas()
    fireEvent(h.note, pointer('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(h.svg, pointer('pointermove', { clientX: 160, clientY: 100, buttons: 1 }))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(h.onNoteDragEnd).not.toHaveBeenCalled()
    let cancelled = false
    act(() => { cancelled = h.ref.current!.cancelGesture() })
    expect(cancelled).toBe(true)
    expect(h.onNoteDragEnd).toHaveBeenCalledWith(false)
    fireEvent(h.svg, pointer('pointerup', { clientX: 160, clientY: 100 }))
    expect(h.onNoteDragEnd).toHaveBeenCalledTimes(1)
  })
})
