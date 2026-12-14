// @vitest-environment jsdom
//
// The canvas fit reads the floating-card insets at fit time, sizes the paper
// into the free strip, and never refits just because a card opens.

import { useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import { DrawingCanvas, type DrawingCanvasHandle } from '@/components/drawing/DrawingCanvas'
import type { FitObstruction } from '@/components/drawing/viewBox'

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

function viewBoxOf(svg: Element): { x: number; y: number; w: number; h: number } {
  const parts = (svg.getAttribute('viewBox') ?? '').trim().split(/\s+/).map(Number)
  return { x: parts[0]!, y: parts[1]!, w: parts[2]!, h: parts[3]! }
}

function pointer(type: string, init: MouseEventInit): MouseEvent {
  return new MouseEvent(type, { bubbles: true, ...init })
}

const PAPER: [number, number] = [420, 297]

function canvasProps(fitInsets?: () => FitObstruction) {
  return {
    groups: [],
    paper: PAPER,
    hovered: null,
    selected: null,
    pickInfo: () => null,
    viewAt: () => null,
    onHover: () => {},
    onPick: () => {},
    ...(fitInsets !== undefined && { fitInsets }),
  }
}

function FitHarness({ fitInsets }: { fitInsets: () => FitObstruction }) {
  const ref = useRef<DrawingCanvasHandle>(null)
  return (
    <>
      <button type="button" onClick={() => ref.current?.fit()}>Fit sheet</button>
      <DrawingCanvas ref={ref} {...canvasProps(fitInsets)} />
    </>
  )
}

function CardHarness() {
  const [open, setOpen] = useState(false)
  const fitInsets = () => open ? { left: 280, right: 0 } : { left: 0, right: 0 }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open card</button>
      <div className="card-slot">
        {open && <div className="glass-panel drawing-edit-panel">card</div>}
      </div>
      <DrawingCanvas {...canvasProps(fitInsets)} />
    </>
  )
}

beforeEach(() => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => RECT)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('drawing canvas fit', () => {
  it('reads fitInsets at fit time and changes the result when the insets change', () => {
    const fitInsets = vi.fn<() => FitObstruction>(() => ({ left: 0, right: 0 }))
    const { container, getByRole } = render(<FitHarness fitInsets={fitInsets} />)
    const svg = container.querySelector('svg')!
    const initial = viewBoxOf(svg)
    const before = fitInsets.mock.calls.length
    expect(before).toBeGreaterThan(0)

    fireEvent.click(getByRole('button', { name: 'Fit sheet' }))
    expect(fitInsets.mock.calls.length).toBe(before + 1)
    expect(viewBoxOf(svg)).toEqual(initial)

    fitInsets.mockImplementation(() => ({ left: 280, right: 320 }))
    fireEvent.click(getByRole('button', { name: 'Fit sheet' }))
    expect(fitInsets.mock.calls.length).toBe(before + 2)
    const shifted = viewBoxOf(svg)
    expect(shifted).not.toEqual(initial)
    // The paper maps inside the free strip between the panes.
    const scale = RECT.width / shifted.w
    expect((0 - shifted.x) * scale).toBeGreaterThanOrEqual(280)
    expect((420 - shifted.x) * scale).toBeLessThanOrEqual(RECT.width - 320)
    const paperCenter = ((0 - shifted.x) * scale + (420 - shifted.x) * scale) / 2
    expect(paperCenter).toBeCloseTo((280 + RECT.width - 320) / 2, 6)
  })

  it('leaves a manually panned sheet alone when a card opens', () => {
    const { container, getByRole } = render(<CardHarness />)
    const svg = container.querySelector('svg')!
    fireEvent(svg, pointer('pointerdown', { button: 1, clientX: 100, clientY: 100, buttons: 4 }))
    fireEvent(svg, pointer('pointermove', { clientX: 160, clientY: 130, buttons: 4 }))
    fireEvent(svg, pointer('pointerup', { clientX: 160, clientY: 130 }))
    const panned = viewBoxOf(svg)

    fireEvent.click(getByRole('button', { name: 'Open card' }))
    expect(container.querySelector('.drawing-edit-panel')).not.toBeNull()
    expect(viewBoxOf(svg)).toEqual(panned)
  })
})
