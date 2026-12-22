// @vitest-environment jsdom
//
// While placing a projected view the ghost sits where the click would commit:
// on the axis line from the parent centre, or under the pointer for a diagonal.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import { DrawingCanvas, type DrawingGhost } from '@/components/drawing/DrawingCanvas'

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

function viewBoxOf(svg: Element): { x: number; y: number; w: number; h: number } {
  const parts = (svg.getAttribute('viewBox') ?? '').trim().split(/\s+/).map(Number)
  return { x: parts[0]!, y: parts[1]!, w: parts[2]!, h: parts[3]! }
}

function clientForSheet(svg: Element, x: number, y: number): [number, number] {
  const vb = viewBoxOf(svg)
  return [
    ((x - vb.x) / vb.w) * RECT.width + RECT.left,
    ((PAPER[1] - y - vb.y) / vb.h) * RECT.height + RECT.top,
  ]
}

beforeEach(() => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => RECT)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('drawing canvas placement ghost', () => {
  it.each([
    { name: 'snaps an axis view onto its line', pointer: [160, 110], expected: [160, 100] },
    { name: 'follows the pointer for an isometric view', pointer: [160, 150], expected: [160, 150] },
  ])('$name', ({ pointer, expected }) => {
    const parentAt: [number, number] = [100, 100]
    const ghost: DrawingGhost = {
      kind: 'projected',
      size: [40, 25],
      snap: { parentAt, angle: 'first_angle' },
    }
    const { container } = render(
      <DrawingCanvas
        groups={[]}
        paper={PAPER}
        hovered={null}
        selection={[]}
        pickInfo={() => null}
        viewAt={() => null}
        onHover={() => {}}
        onPick={() => {}}
        ghost={ghost}
      />,
    )
    const svg = container.querySelector('svg')!
    const [clientX, clientY] = clientForSheet(svg, pointer[0]!, pointer[1]!)
    fireEvent(svg, new MouseEvent('pointermove', { bubbles: true, clientX, clientY }))
    const rect = container.querySelector('.drawing-ghost rect')!
    expect(rect).not.toBeNull()

    expect(Number(rect.getAttribute('x')) + 20).toBeCloseTo(expected[0]!, 6)
    expect(Number(rect.getAttribute('y')) + 12.5).toBeCloseTo(expected[1]!, 6)
  })
})
