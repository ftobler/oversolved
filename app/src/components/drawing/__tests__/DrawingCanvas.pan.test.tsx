// @vitest-environment jsdom
//
// The drawing canvas maps pointer pixels to sheet millimetres. This suite pins
// the pan, right-drag, click-after-pan and view-drag contracts against a
// getScreenCTM stub that derives its matrix from the live viewBox, the way a
// real browser does.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import type { DrawingPickInfo } from '@/drawing/engine'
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
  // jsdom has no PointerEvent; a MouseEvent carries the coordinates the canvas
  // reads and React dispatches it by type.
  return new MouseEvent(type, { bubbles: true, ...init })
}

// Mirror a browser's SVG mapping: the matrix follows the svg's current viewBox
// attribute and the element's fixed client rect, so a pan that feeds the new
// viewBox back into clientToRoot jitters exactly as it does in the app.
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

function renderCanvas(overrides: Partial<Parameters<typeof DrawingCanvas>[0]> = {}) {
  const onPick = vi.fn<(pick: string, info: DrawingPickInfo | null) => void>()
  const utils = render(
    <DrawingCanvas
      groups={[]}
      paper={[420, 297]}
      hovered={null}
      selected={null}
      pickInfo={() => null}
      viewAt={() => null}
      onHover={() => {}}
      onPick={onPick}
      {...overrides}
    />,
  )
  const svg = utils.container.querySelector<SVGSVGElement>('svg')!
  stubScreenCTM(svg)
  return { ...utils, svg, onPick }
}

beforeEach(() => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => RECT)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('drawing canvas pan', () => {
  it('keeps every middle-drag move on the start-frame pixel budget', () => {
    const { svg } = renderCanvas()
    const start = viewBoxOf(svg)
    const mmPerPx = start.w / RECT.width

    fireEvent(svg, pointer('pointerdown', { button: 1, clientX: 100, clientY: 100, buttons: 4 }))
    let previous = start.x
    for (let k = 1; k <= 20; k += 1) {
      fireEvent(svg, pointer('pointermove', { clientX: 100 + 10 * k, clientY: 100, buttons: 4 }))
      const current = viewBoxOf(svg).x
      const expected = start.x - 10 * k * mmPerPx
      expect(Math.abs(current - expected)).toBeLessThanOrEqual(1e-9)
      expect(current).toBeLessThan(previous)
      previous = current
    }
  })

  it('pans exactly the same on a right drag as on a middle drag', () => {
    const trail = (button: number, buttons: number) => {
      const { svg, unmount } = renderCanvas()
      const trail = [viewBoxOf(svg)]
      fireEvent(svg, pointer('pointerdown', { button, clientX: 100, clientY: 100, buttons }))
      for (let k = 1; k <= 12; k += 1) {
        fireEvent(svg, pointer('pointermove', { clientX: 100 + 10 * k, clientY: 100 + 3 * k, buttons }))
        trail.push(viewBoxOf(svg))
      }
      unmount()
      return trail
    }
    const middle = trail(1, 4)
    const right = trail(2, 2)
    expect(right).toHaveLength(middle.length)
    for (let k = 0; k < middle.length; k += 1) {
      expect(right[k]!.x).toBeCloseTo(middle[k]!.x, 12)
      expect(right[k]!.y).toBeCloseTo(middle[k]!.y, 12)
      expect(right[k]!.w).toBeCloseTo(middle[k]!.w, 12)
      expect(right[k]!.h).toBeCloseTo(middle[k]!.h, 12)
    }
    expect(right.at(-1)!.x).toBeLessThan(right[0]!.x)
  })

  it('leaves a stationary right press as a plain right click', () => {
    const { svg, onPick } = renderCanvas()
    const before = viewBoxOf(svg)
    fireEvent(svg, pointer('pointerdown', { button: 2, clientX: 100, clientY: 100, buttons: 2 }))
    fireEvent(svg, pointer('pointerup', { clientX: 100, clientY: 100 }))
    expect(onPick).not.toHaveBeenCalled()
    expect(viewBoxOf(svg)).toEqual(before)
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    svg.dispatchEvent(menu)
    expect(menu.defaultPrevented).toBe(true)
  })

  it('clears the pan on release so a following click still picks', () => {
    const groups = [{ key: 'pick', rev: '1', svg: '<rect data-pick="edge:1" x="0" y="0" width="20" height="20" />' }]
    const { svg, onPick, container } = renderCanvas({ groups })
    fireEvent(svg, pointer('pointerdown', { button: 1, clientX: 100, clientY: 100, buttons: 4 }))
    fireEvent(svg, pointer('pointermove', { clientX: 140, clientY: 100, buttons: 4 }))
    fireEvent(svg, pointer('pointerup', { clientX: 140, clientY: 100 }))
    const panned = viewBoxOf(svg)
    fireEvent(svg, pointer('pointermove', { clientX: 180, clientY: 100 }))
    expect(viewBoxOf(svg)).toEqual(panned)

    const pick = container.querySelector<SVGElement>('[data-pick="edge:1"]')!
    fireEvent(pick, pointer('pointerdown', { button: 0, clientX: 140, clientY: 100, buttons: 1 }))
    fireEvent(pick, pointer('pointerup', { clientX: 140, clientY: 100 }))
    expect(onPick).toHaveBeenCalledWith('edge:1', null)
  })

  it('follows a ResizeObserver resize at the same millimetres per pixel and centre', () => {
    const callbacks: ResizeObserverCallback[] = []
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        callbacks.push(callback)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const { svg } = renderCanvas()
    const start = viewBoxOf(svg)
    const mmPerPx = start.w / RECT.width
    const cx = start.x + start.w / 2
    const cy = start.y + start.h / 2
    act(() => {
      callbacks[0]!([{ contentRect: { width: 1000, height: 400 } } as ResizeObserverEntry], {} as ResizeObserver)
    })
    const next = viewBoxOf(svg)
    expect(next.w / 1000).toBeCloseTo(mmPerPx, 12)
    expect(next.h / 400).toBeCloseTo(mmPerPx, 12)
    expect(next.w / next.h).toBeCloseTo(1000 / 400, 12)
    expect(next.x + next.w / 2).toBeCloseTo(cx, 12)
    expect(next.y + next.h / 2).toBeCloseTo(cy, 12)
  })

  it('keeps the view drag sheet delta at millimetres per pixel', () => {
    const groups = [{
      key: 'view',
      rev: '1',
      svg: '<g data-group="view:v1" data-pick="view:v1"><rect x="0" y="0" width="20" height="20" /></g>',
    }]
    const onViewDragStart = vi.fn<(viewId: string) => void>()
    const onViewDragMove = vi.fn<(to: [number, number]) => void>()
    const onViewDragEnd = vi.fn<(moved: boolean) => void>()
    const { svg, container } = renderCanvas({
      groups,
      pickInfo: pick => pick === 'view:v1' ? { kind: 'view', view: 'v1' } : null,
      viewAt: id => id === 'v1' ? [100, 200] : null,
      onViewDragStart,
      onViewDragMove,
      onViewDragEnd,
    })
    const pick = container.querySelector<SVGElement>('[data-pick="view:v1"]')!
    const start = viewBoxOf(svg)
    const mmPerPx = start.w / RECT.width
    expect(start.h / RECT.height).toBeCloseTo(mmPerPx, 12)

    fireEvent(pick, pointer('pointerdown', { button: 0, clientX: 100, clientY: 100, buttons: 1 }))
    fireEvent(svg, pointer('pointermove', { clientX: 140, clientY: 120, buttons: 1 }))
    expect(onViewDragStart).toHaveBeenCalledWith('v1')
    expect(onViewDragMove).toHaveBeenCalledTimes(1)
    const [to] = onViewDragMove.mock.calls[0]!
    expect(Math.abs(to[0] - (100 + 40 * mmPerPx))).toBeLessThanOrEqual(1e-9)
    expect(Math.abs(to[1] - (200 - 20 * mmPerPx))).toBeLessThanOrEqual(1e-9)
    fireEvent(svg, pointer('pointerup', { clientX: 140, clientY: 120 }))
    expect(onViewDragEnd).toHaveBeenCalledWith(true)
  })
})
