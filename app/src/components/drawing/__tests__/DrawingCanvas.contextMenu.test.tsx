// @vitest-environment jsdom
//
// The sheet's right click: a right press released without travel reports the
// pick under the pointer and the client point, the viewport's stationary
// release rule; a right drag past the slop stays a pan. A touch hold is the
// same request. Empty paper and an active tool open nothing.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import type { DrawingPickInfo } from '@/drawing/engine'
import { DrawingCanvas } from '@/components/drawing/DrawingCanvas'
import { LONG_PRESS_HOLD_MS } from '@/hooks/useLongPress'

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

const GROUPS = [{
  key: 'view',
  rev: '1',
  svg: '<g data-group="view:v1"><rect data-pick="e:v1:q" x="0" y="0" width="20" height="20" /></g>',
}]

const INFO: DrawingPickInfo = { kind: 'edge', view: 'v1' }

// jsdom has no PointerEvent: a MouseEvent carries the coordinates, and the
// pointer fields the gestures read are stamped on it.
function pointer(type: string, init: MouseEventInit & { pointerType?: string; pointerId?: number }): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init })
  Object.defineProperty(event, 'pointerType', { value: init.pointerType ?? 'mouse' })
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 })
  Object.defineProperty(event, 'isPrimary', { value: true })
  return event
}

function viewBoxOf(svg: Element): string {
  return svg.getAttribute('viewBox') ?? ''
}

function renderCanvas(overrides: Partial<Parameters<typeof DrawingCanvas>[0]> = {}) {
  const onContextPick = vi.fn<(pick: string, info: DrawingPickInfo | null, client: [number, number]) => void>()
  const utils = render(
    <DrawingCanvas
      groups={GROUPS}
      paper={[420, 297]}
      hovered={null}
      selection={[]}
      pickInfo={pick => pick === 'e:v1:q' ? INFO : null}
      viewAt={() => null}
      onHover={() => {}}
      onPick={() => {}}
      onContextPick={onContextPick}
      {...overrides}
    />,
  )
  const svg = utils.container.querySelector<SVGSVGElement>('svg')!
  const edge = utils.container.querySelector<SVGElement>('.drawing-hit [data-pick="e:v1:q"]')!
  return { ...utils, svg, edge, onContextPick }
}

beforeEach(() => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => RECT)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('drawing canvas context menu', () => {
  it('reports the pick and client point on a stationary right release', () => {
    const { edge, onContextPick } = renderCanvas()
    fireEvent(edge, pointer('pointerdown', { button: 2, buttons: 2, clientX: 100, clientY: 80 }))
    fireEvent(edge, pointer('pointerup', { button: 2, clientX: 101, clientY: 81 }))
    expect(onContextPick).toHaveBeenCalledTimes(1)
    expect(onContextPick).toHaveBeenCalledWith('e:v1:q', INFO, [101, 81])
  })

  it('pans on a right drag past the slop and reports nothing', () => {
    const { svg, edge, onContextPick } = renderCanvas()
    const before = viewBoxOf(svg)
    fireEvent(edge, pointer('pointerdown', { button: 2, buttons: 2, clientX: 100, clientY: 80 }))
    fireEvent(svg, pointer('pointermove', { buttons: 2, clientX: 140, clientY: 80 }))
    fireEvent(edge, pointer('pointerup', { button: 2, clientX: 140, clientY: 80 }))
    expect(viewBoxOf(svg)).not.toBe(before)
    expect(onContextPick).not.toHaveBeenCalled()
  })

  it('reports nothing for a middle click', () => {
    const { edge, onContextPick } = renderCanvas()
    fireEvent(edge, pointer('pointerdown', { button: 1, buttons: 4, clientX: 100, clientY: 80 }))
    fireEvent(edge, pointer('pointerup', { button: 1, clientX: 100, clientY: 80 }))
    expect(onContextPick).not.toHaveBeenCalled()
  })

  it('opens nothing on empty paper', () => {
    const { svg, onContextPick } = renderCanvas()
    fireEvent(svg, pointer('pointerdown', { button: 2, buttons: 2, clientX: 600, clientY: 500 }))
    fireEvent(svg, pointer('pointerup', { button: 2, clientX: 600, clientY: 500 }))
    expect(onContextPick).not.toHaveBeenCalled()
  })

  it('opens nothing while a tool owns the clicks', () => {
    const { edge, onContextPick } = renderCanvas({ toolActive: true, onAnchorPick: () => {} })
    fireEvent(edge, pointer('pointerdown', { button: 2, buttons: 2, clientX: 100, clientY: 80 }))
    fireEvent(edge, pointer('pointerup', { button: 2, clientX: 100, clientY: 80 }))
    expect(onContextPick).not.toHaveBeenCalled()
  })

  it('keeps preventing the native menu', () => {
    const { svg } = renderCanvas()
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    svg.dispatchEvent(menu)
    expect(menu.defaultPrevented).toBe(true)
  })

  it('reports a touch hold on an element at its release point', () => {
    vi.useFakeTimers()
    const { edge, onContextPick } = renderCanvas()
    fireEvent(edge, pointer('pointerdown', { button: 0, buttons: 1, clientX: 100, clientY: 80, pointerType: 'touch' }))
    act(() => { vi.advanceTimersByTime(LONG_PRESS_HOLD_MS + 10) })
    fireEvent(edge, pointer('pointerup', { button: 0, clientX: 101, clientY: 80, pointerType: 'touch' }))
    expect(onContextPick).toHaveBeenCalledTimes(1)
    expect(onContextPick).toHaveBeenCalledWith('e:v1:q', INFO, [101, 80])
  })

  it('treats a touch hold on a dimension as the menu, never also a tap', () => {
    vi.useFakeTimers()
    const onPick = vi.fn()
    const { container, onContextPick } = renderCanvas({
      groups: [{ key: 'dims', rev: '1', svg: '<g data-group="dimensions:v1"><rect data-pick="d:d1" x="0" y="0" width="20" height="5" /></g>' }],
      pickInfo: pick => pick === 'd:d1' ? { kind: 'dimension', feature: 'd1' } : null,
      onPick,
      onDimensionDragStart: () => {},
    })
    const dimension = container.querySelector<SVGElement>('.drawing-hit [data-pick="d:d1"]')!
    fireEvent(dimension, pointer('pointerdown', { button: 0, buttons: 1, clientX: 100, clientY: 80, pointerType: 'touch' }))
    act(() => { vi.advanceTimersByTime(LONG_PRESS_HOLD_MS + 10) })
    fireEvent(dimension, pointer('pointerup', { button: 0, clientX: 100, clientY: 80, pointerType: 'touch' }))
    expect(onContextPick).toHaveBeenCalledWith('d:d1', { kind: 'dimension', feature: 'd1' }, [100, 80])
    expect(onPick).not.toHaveBeenCalled()
  })

  it('still picks a dimension on a short touch tap', () => {
    vi.useFakeTimers()
    const onPick = vi.fn()
    const { container, onContextPick } = renderCanvas({
      groups: [{ key: 'dims', rev: '1', svg: '<g data-group="dimensions:v1"><rect data-pick="d:d1" x="0" y="0" width="20" height="5" /></g>' }],
      pickInfo: pick => pick === 'd:d1' ? { kind: 'dimension', feature: 'd1' } : null,
      onPick,
      onDimensionDragStart: () => {},
    })
    const dimension = container.querySelector<SVGElement>('.drawing-hit [data-pick="d:d1"]')!
    fireEvent(dimension, pointer('pointerdown', { button: 0, buttons: 1, clientX: 100, clientY: 80, pointerType: 'touch' }))
    fireEvent(dimension, pointer('pointerup', { button: 0, clientX: 100, clientY: 80, pointerType: 'touch' }))
    expect(onPick).toHaveBeenCalledTimes(1)
    expect(onContextPick).not.toHaveBeenCalled()
  })

  it('reports nothing for a touch tap shorter than the hold', () => {
    vi.useFakeTimers()
    const { edge, onContextPick } = renderCanvas()
    fireEvent(edge, pointer('pointerdown', { button: 0, buttons: 1, clientX: 100, clientY: 80, pointerType: 'touch' }))
    act(() => { vi.advanceTimersByTime(LONG_PRESS_HOLD_MS / 3) })
    fireEvent(edge, pointer('pointerup', { button: 0, clientX: 100, clientY: 80, pointerType: 'touch' }))
    expect(onContextPick).not.toHaveBeenCalled()
  })

  it('arms no touch hold while a tool owns the clicks', () => {
    vi.useFakeTimers()
    const { edge, onContextPick } = renderCanvas({ toolActive: true, ghost: { kind: 'base', size: [40, 25] }, onPlace: () => {} })
    fireEvent(edge, pointer('pointerdown', { button: 0, buttons: 1, clientX: 100, clientY: 80, pointerType: 'touch' }))
    act(() => { vi.advanceTimersByTime(LONG_PRESS_HOLD_MS + 10) })
    fireEvent(edge, pointer('pointerup', { button: 0, clientX: 100, clientY: 80, pointerType: 'touch' }))
    expect(onContextPick).not.toHaveBeenCalled()
  })
})
