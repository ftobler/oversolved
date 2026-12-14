// @vitest-environment jsdom
//
// The canvas window select: a left drag from empty paper reports the sheet-space
// rectangle to the page (it is not a document mutation), Ctrl/Cmd marks it
// additive, Escape cancels it, and a press on a view still starts a view drag.
// A stationary empty press clears the selection through the background path.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import type { DrawingPickInfo } from '@/drawing/engine'
import type { SelectRegion } from '@/drawing/selection'
import { DrawingCanvas } from '@/components/drawing/DrawingCanvas'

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
  const utils = render(
    <DrawingCanvas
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
  return { ...utils, svg, onPick, onBackgroundPick, onLassoSelect }
}

beforeEach(() => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => RECT)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('drawing canvas lasso', () => {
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

  it('cancels a lasso in progress on Escape', () => {
    const { svg, container, onLassoSelect, onBackgroundPick } = renderCanvas()
    fireEvent(svg, pointer('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(svg, pointer('pointermove', { clientX: 220, clientY: 180, buttons: 1 }))
    expect(container.querySelector('.drawing-lasso')).not.toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(container.querySelector('.drawing-lasso')).toBeNull()
    fireEvent(svg, pointer('pointerup', { clientX: 220, clientY: 180 }))
    expect(onLassoSelect).not.toHaveBeenCalled()
    expect(onBackgroundPick).not.toHaveBeenCalled()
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
