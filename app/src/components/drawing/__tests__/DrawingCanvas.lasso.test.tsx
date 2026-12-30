// @vitest-environment jsdom
//
// The canvas window select: a left drag from empty paper reports the sheet-space
// rectangle to the page (it is not a document mutation), Ctrl/Cmd marks it
// additive, Escape cancels it, and a press on a view still starts a view drag.
// A stationary empty press clears the selection through the background path.

import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import type { DrawingPickInfo } from '@/drawing/engine'
import type { SelectRegion } from '@/drawing/selection'
import { DrawingCanvas, type DrawingCanvasHandle } from '@/components/drawing/DrawingCanvas'

const RECT = {
  left: 0,
  top: 0,
  width: 800,
  height: 600,
  right: 800,
  bottom: 600,
  x: 0,
  y: 0,
  toJSON: () => ({}),
} as DOMRect

const PAPER: [number, number] = [420, 297]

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
      const e = RECT.left - vb.x * sx
      const f = RECT.top - vb.y * sy
      return {
        a: sx,
        b: 0,
        c: 0,
        d: sy,
        e,
        f,
        inverse() {
          return { a: 1 / sx, b: 0, c: 0, d: 1 / sy, e: -e / sx, f: -f / sy, inverse: () => this }
        },
      }
    },
  })
}

function sheetPoint(svg: SVGSVGElement, clientX: number, clientY: number): [number, number] {
  const vb = viewBoxOf(svg)
  return [
    vb.x + (clientX * vb.w) / RECT.width,
    PAPER[1] - (vb.y + (clientY * vb.h) / RECT.height),
  ]
}

function renderCanvas(overrides: Partial<Parameters<typeof DrawingCanvas>[0]> = {}) {
  const onLassoSelect = vi.fn<(region: SelectRegion, additive: boolean) => void>()
  const onBackgroundPick = vi.fn()
  const onPick = vi.fn<(pick: string, info: DrawingPickInfo | null, additive?: boolean) => void>()
  const ref = createRef<DrawingCanvasHandle>()
  const utils = render(
    <DrawingCanvas
      ref={ref}
      groups={[]}
      paper={PAPER}
      hovered={null}
      selection={[]}
      pickInfo={() => null}
      viewAt={() => null}
      onHover={() => {}}
      onPick={onPick}
      onBackgroundPick={onBackgroundPick}
      onLassoSelect={onLassoSelect}
      {...overrides}
    />,
  )
  const svg = utils.container.querySelector<SVGSVGElement>('svg')!
  stubScreenCTM(svg)
  return { ...utils, svg, ref, onPick, onBackgroundPick, onLassoSelect }
}

beforeEach(() => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => RECT)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('drawing canvas lasso', () => {
  it('leaves dragged labels out of the lasso boxes, wherever they are', () => {
    const infos: Record<string, DrawingPickInfo> = {
      'vl:v1': { kind: 'view_label', view: 'v1', at: [300, 20] },
      'dl:v2': { kind: 'detail_label', view: 'v2', at: [10, 280] },
      'sl:v3:start': { kind: 'section_label', view: 'v3', end: 'start', at: [300, 20] },
      'sl:v3:end': { kind: 'section_label', view: 'v3', end: 'end', at: [10, 280] },
      'lc:c1': { kind: 'local_cut', feature: 'c1', view: 'v1', traced: false },
      'n:n1': { kind: 'note', feature: 'n1' },
    }
    const { ref } = renderCanvas({
      groups: [{
        key: 'annotations:v1',
        rev: '1',
        svg: '<g data-group="annotations:v1"><text data-pick="vl:v1">V</text><text data-pick="dl:v2">A</text><text data-pick="sl:v3:start">A&apos;</text><text data-pick="sl:v3:end">A</text><polygon data-pick="lc:c1" points="0,0 5,0 5,5 0,5" /><text data-pick="n:n1">N</text></g>',
      }],
      pickInfo: pick => infos[pick] ?? null,
    })
    expect(ref.current!.selectionBoxes().map(box => box.id)).toEqual(['n1'])
  })

  it('reports an empty-paper drag as a sheet-coordinate region, drawn as an overlay', () => {
    const { svg, container, onLassoSelect, onBackgroundPick } = renderCanvas()
    const start = sheetPoint(svg, 100, 100)
    const end = sheetPoint(svg, 220, 180)

    fireEvent(svg, pointer('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    expect(container.querySelector('.drawing-lasso')).toBeNull()
    fireEvent(svg, pointer('pointermove', { clientX: 220, clientY: 180, buttons: 1 }))
    expect(container.querySelector('.drawing-lasso')).not.toBeNull()
    fireEvent(svg, pointer('pointerup', { clientX: 220, clientY: 180 }))

    expect(container.querySelector('.drawing-lasso')).toBeNull()
    expect(onBackgroundPick).not.toHaveBeenCalled()
    expect(onLassoSelect).toHaveBeenCalledTimes(1)
    const [region, additive] = onLassoSelect.mock.calls[0]!
    expect(additive).toBe(false)
    expect(region.minX).toBeCloseTo(Math.min(start[0], end[0]), 6)
    expect(region.maxX).toBeCloseTo(Math.max(start[0], end[0]), 6)
    expect(region.minY).toBeCloseTo(Math.min(start[1], end[1]), 6)
    expect(region.maxY).toBeCloseTo(Math.max(start[1], end[1]), 6)
  })

  it('marks a Ctrl or Cmd drag additive', () => {
    const { svg, onLassoSelect } = renderCanvas()
    fireEvent(svg, pointer('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1, ctrlKey: true }))
    fireEvent(svg, pointer('pointermove', { clientX: 180, clientY: 160, buttons: 1, ctrlKey: true }))
    fireEvent(svg, pointer('pointerup', { clientX: 180, clientY: 160, ctrlKey: true }))
    expect(onLassoSelect).toHaveBeenCalledTimes(1)
    expect(onLassoSelect.mock.calls[0]![1]).toBe(true)
  })

  it('clears the selection on an empty press without travel', () => {
    const { svg, onBackgroundPick, onLassoSelect } = renderCanvas()
    fireEvent(svg, pointer('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(svg, pointer('pointerup', { clientX: 101, clientY: 100 }))
    expect(onBackgroundPick).toHaveBeenCalledTimes(1)
    expect(onLassoSelect).not.toHaveBeenCalled()
  })

  it('clears an in-progress lasso through cancelGesture, not its own Escape listener', () => {
    const { svg, container, ref, onLassoSelect, onBackgroundPick } = renderCanvas()
    fireEvent(svg, pointer('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(svg, pointer('pointermove', { clientX: 220, clientY: 180, buttons: 1 }))
    expect(container.querySelector('.drawing-lasso')).not.toBeNull()
    // Escape belongs to the page command; the canvas alone does not consume it.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(container.querySelector('.drawing-lasso')).not.toBeNull()
    let cancelled = false
    act(() => { cancelled = ref.current!.cancelGesture() })
    expect(cancelled).toBe(true)
    expect(container.querySelector('.drawing-lasso')).toBeNull()
    fireEvent(svg, pointer('pointerup', { clientX: 220, clientY: 180 }))
    expect(onLassoSelect).not.toHaveBeenCalled()
    expect(onBackgroundPick).not.toHaveBeenCalled()
    act(() => { cancelled = ref.current!.cancelGesture() })
    expect(cancelled).toBe(false)
  })

  it('abandons an active view drag through cancelGesture with moved false', () => {
    const groups = [{
      key: 'view',
      rev: '1',
      svg: '<g data-group="view:v1" data-pick="view:v1"><rect x="0" y="0" width="20" height="20" /></g>',
    }]
    const onViewDragStart = vi.fn<(viewId: string) => void>()
    const onViewDragMove = vi.fn<(to: [number, number]) => void>()
    const onViewDragEnd = vi.fn<(moved: boolean) => void>()
    const { svg, container, ref } = renderCanvas({
      groups,
      pickInfo: pick => pick === 'view:v1' ? { kind: 'view', view: 'v1' } : null,
      viewAt: id => id === 'v1' ? [100, 200] : null,
      onViewDragStart,
      onViewDragMove,
      onViewDragEnd,
    })
    const pick = container.querySelector<SVGElement>('[data-pick="view:v1"]')!
    fireEvent(pick, pointer('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(svg, pointer('pointermove', { clientX: 140, clientY: 120, buttons: 1 }))
    expect(onViewDragStart).toHaveBeenCalledWith('v1')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onViewDragEnd).not.toHaveBeenCalled()
    let cancelled = false
    act(() => { cancelled = ref.current!.cancelGesture() })
    expect(cancelled).toBe(true)
    expect(onViewDragEnd).toHaveBeenCalledTimes(1)
    expect(onViewDragEnd).toHaveBeenCalledWith(false)
    const moves = onViewDragMove.mock.calls.length
    fireEvent(svg, pointer('pointermove', { clientX: 220, clientY: 160, buttons: 1 }))
    expect(onViewDragMove).toHaveBeenCalledTimes(moves)
    fireEvent(svg, pointer('pointerup', { clientX: 220, clientY: 160 }))
    expect(onViewDragEnd).toHaveBeenCalledTimes(1)
  })

  it('passes Ctrl or Cmd additive on immediate note, title and dimension picks', () => {
    const infoByPick: Record<string, DrawingPickInfo> = {
      'n:n1': { kind: 'note', feature: 'n1' },
      't:s1:title': { kind: 'title', feature: 's1', field: 'title' },
      'd:d1': { kind: 'dimension', feature: 'd1', view: 'v1' },
    }
    const groups = [
      { key: 'annotations:v1', rev: '1', svg: '<g data-group="annotations:v1"><text data-pick="n:n1">NOTE</text></g>' },
      { key: 'sheet:s1', rev: '1', svg: '<g data-group="sheet:s1"><text data-pick="t:s1:title">T</text></g>' },
      { key: 'dimensions:v1', rev: '1', svg: '<g data-group="dimensions:v1"><text data-pick="d:d1">40</text></g>' },
    ]
    const { container, onPick } = renderCanvas({
      groups,
      pickInfo: pick => infoByPick[pick] ?? null,
    })
    const click = (pick: string, mods: MouseEventInit) => {
      const element = container.querySelector<SVGElement>(`[data-pick="${pick}"]`)!
      fireEvent(element, pointer('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1, ...mods }))
    }
    click('n:n1', { ctrlKey: true })
    expect(onPick).toHaveBeenLastCalledWith('n:n1', infoByPick['n:n1'], true)
    click('t:s1:title', { metaKey: true })
    expect(onPick).toHaveBeenLastCalledWith('t:s1:title', infoByPick['t:s1:title'], true)
    click('d:d1', { ctrlKey: true })
    expect(onPick).toHaveBeenLastCalledWith('d:d1', infoByPick['d:d1'], true)
  })

  it('maps a collapsed horizontal primitive through its screen rect', () => {
    const groups = [{
      key: 'annotations:v1',
      rev: '1',
      svg: '<g data-group="annotations:v1"><line data-pick="n:n1" x1="50" y1="60" x2="150" y2="60" /></g>',
    }]
    const { svg, container, ref } = renderCanvas({
      groups,
      pickInfo: pick => pick === 'n:n1' ? { kind: 'note', feature: 'n1' } : null,
    })
    const line = container.querySelector<SVGLineElement>('[data-pick="n:n1"]')!
    vi.spyOn(line, 'getBoundingClientRect').mockReturnValue({
      left: 100, top: 100, width: 50, height: 0, right: 150, bottom: 100,
      x: 100, y: 100, toJSON: () => ({}),
    } as DOMRect)
    const vb = viewBoxOf(svg)
    const expectedX = (clientX: number) => vb.x + (clientX * vb.w) / RECT.width
    const expectedY = PAPER[1] - (vb.y + (100 * vb.h) / RECT.height)
    const boxes = ref.current!.selectionBoxes()
    expect(boxes).toHaveLength(1)
    expect(boxes[0]!.id).toBe('n1')
    expect(boxes[0]!.minX).toBeCloseTo(expectedX(100), 6)
    expect(boxes[0]!.maxX).toBeCloseTo(expectedX(150), 6)
    expect(boxes[0]!.minY).toBeCloseTo(expectedY, 6)
    expect(boxes[0]!.maxY).toBeCloseTo(expectedY, 6)
  })

  it('maps a primitive getBBox fallback from sheet-local y-up coordinates', () => {
    const groups = [{
      key: 'annotations:v1',
      rev: '1',
      svg: '<g data-group="annotations:v1"><line data-pick="n:n1" x1="50" y1="60" x2="150" y2="80" /></g>',
    }]
    const { svg, container, ref } = renderCanvas({
      groups,
      pickInfo: pick => pick === 'n:n1' ? { kind: 'note', feature: 'n1' } : null,
    })
    Object.defineProperty(svg, 'getScreenCTM', { configurable: true, value: undefined })
    const line = container.querySelector<SVGLineElement>('[data-pick="n:n1"]')!
    Object.defineProperty(line, 'getBBox', {
      configurable: true,
      value: () => ({ x: 50, y: 60, width: 100, height: 20 }),
    })
    const boxes = ref.current!.selectionBoxes()
    expect(boxes).toEqual([{
      id: 'n1', minX: 50, minY: 60, maxX: 150, maxY: 80,
    }])
  })

  it('starts a view drag instead when the press lands on a view', () => {
    const groups = [{
      key: 'view',
      rev: '1',
      svg: '<g data-group="view:v1" data-pick="view:v1"><rect x="0" y="0" width="20" height="20" /></g>',
    }]
    const onViewDragStart = vi.fn<(viewId: string) => void>()
    const onViewDragMove = vi.fn<(to: [number, number]) => void>()
    const onViewDragEnd = vi.fn<(moved: boolean) => void>()
    const { svg, container, onLassoSelect } = renderCanvas({
      groups,
      pickInfo: pick => pick === 'view:v1' ? { kind: 'view', view: 'v1' } : null,
      viewAt: id => id === 'v1' ? [100, 200] : null,
      onViewDragStart,
      onViewDragMove,
      onViewDragEnd,
    })
    const pick = container.querySelector<SVGElement>('[data-pick="view:v1"]')!
    fireEvent(pick, pointer('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(svg, pointer('pointermove', { clientX: 140, clientY: 120, buttons: 1 }))
    fireEvent(svg, pointer('pointerup', { clientX: 140, clientY: 120 }))
    expect(onViewDragStart).toHaveBeenCalledWith('v1')
    expect(onViewDragMove).toHaveBeenCalledTimes(1)
    expect(onViewDragEnd).toHaveBeenCalledWith(true)
    expect(onLassoSelect).not.toHaveBeenCalled()
  })
})
