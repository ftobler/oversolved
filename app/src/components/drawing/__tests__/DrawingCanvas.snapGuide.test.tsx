// @vitest-environment jsdom
//
// The canvas draws an active dimension snap guide in its overlay layer with a
// non-scaling stroke, and draws nothing when no snap is active.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import type { DrawingSnapOptions, DrawingSnapResult } from '@/drawing/engine'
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

function renderCanvas(snapGuide: DrawingSnapResult | null): ReturnType<typeof render> {
  return render(
    <DrawingCanvas
      groups={[]}
      paper={PAPER}
      hovered={null}
      selection={[]}
      pickInfo={() => null}
      viewAt={() => null}
      onHover={() => {}}
      onPick={() => {}}
      snapGuide={snapGuide}
    />,
  )
}

beforeEach(() => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => RECT)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('drawing canvas snap guide', () => {
  it('is absent when no snap is active', () => {
    const { container } = renderCanvas(null)
    expect(container.querySelector('.drawing-snap-guide')).toBeNull()
    expect(container.querySelector('.drawing-snap-guide-line')).toBeNull()
    expect(container.querySelector('svg > text')).toBeNull()
  })

  it('draws a grid tick in the overlay with a non-scaling stroke', () => {
    const { container } = renderCanvas({
      at: [150, 145],
      kind: 'grid',
      guide: [[148, 145], [152, 145]],
      centre_guide: null,
    })
    const line = container.querySelector('.drawing-snap-guide-line')
    expect(line).not.toBeNull()
    expect(line?.getAttribute('stroke-dasharray')).toBeNull()
    expect(container.querySelector('.drawing-snap-guide-centre')).toBeNull()
    expect(line?.getAttribute('vector-effect')).toBe('non-scaling-stroke')
    expect(line?.getAttribute('x1')).toBe('148')
    expect(line?.getAttribute('y1')).toBe('145')
    expect(line?.getAttribute('x2')).toBe('152')
    expect(line?.getAttribute('y2')).toBe('145')
    expect(line?.closest('.drawing-visible')).toBeNull()
    expect(line?.closest('.drawing-hit')).toBeNull()
    expect(container.querySelector('svg > text')).toBeNull()
  })

  it('draws an alignment guide as a dashed line', () => {
    const { container } = renderCanvas({
      at: [150, 145],
      kind: { align: { other: 'd2' } },
      guide: [[100, 145], [150, 145]],
      centre_guide: null,
    })
    const line = container.querySelector('.drawing-snap-guide-line')
    expect(line).not.toBeNull()
    expect(line?.getAttribute('stroke-dasharray')).toBe('4 3')
    expect(line?.getAttribute('vector-effect')).toBe('non-scaling-stroke')
  })

  it('draws the centre tick in addition to the offset guide', () => {
    const { container } = renderCanvas({
      at: [150, 145],
      kind: 'grid',
      guide: [[148, 145], [152, 145]],
      centre_guide: [[150, 143], [150, 147]],
    })
    const lines = container.querySelectorAll('.drawing-snap-guide-line')
    expect(lines).toHaveLength(2)
    const centre = container.querySelector('.drawing-snap-guide-centre')
    expect(centre).toBe(lines[1])
    expect(centre?.getAttribute('x1')).toBe('150')
    expect(centre?.getAttribute('y1')).toBe('143')
    expect(centre?.getAttribute('x2')).toBe('150')
    expect(centre?.getAttribute('y2')).toBe('147')
    expect(centre?.getAttribute('stroke-dasharray')).toBeNull()
    expect(centre?.getAttribute('vector-effect')).toBe('non-scaling-stroke')
  })

  it('draws a centre tick alone when only the along axis snapped', () => {
    const { container } = renderCanvas({
      at: [150, 145],
      kind: null,
      guide: null,
      centre_guide: [[150, 143], [150, 147]],
    })
    const lines = container.querySelectorAll('.drawing-snap-guide-line')
    expect(lines).toHaveLength(1)
    expect(lines[0]?.classList.contains('drawing-snap-guide-centre')).toBe(true)
  })

  it('passes Alt and the current millimetres per pixel on a text move', () => {
    const onTextMove = vi.fn()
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
        placingText
        onTextMove={onTextMove}
      />,
    )
    const svg = container.querySelector('svg')!
    const parts = (svg.getAttribute('viewBox') ?? '').trim().split(/\s+/).map(Number)
    const expected = parts[2]! / RECT.width
    fireEvent(svg, new MouseEvent('pointermove', {
      bubbles: true, clientX: 200, clientY: 150, altKey: true,
    }))
    expect(onTextMove).toHaveBeenCalledTimes(1)
    const [, options] = onTextMove.mock.calls[0] as [[number, number], DrawingSnapOptions]
    expect(options.alt).toBe(true)
    expect(options.mmPerPx).toBeCloseTo(expected, 9)
  })

  it('passes Alt and the current millimetres per pixel on a dimension drag move', () => {
    const onDimensionDragStart = vi.fn()
    const onDimensionDragMove = vi.fn()
    const groups = [{
      key: 'dimensions:v1',
      rev: '1',
      svg: '<g data-group="dimensions:v1" transform="matrix(1 0 0 -1 0 297)">'
        + '<text data-pick="d:d1" x="100" y="100">40</text></g>',
    }]
    const { container } = render(
      <DrawingCanvas
        groups={groups}
        paper={PAPER}
        hovered={null}
        selection={[]}
        pickInfo={pick => pick === 'd:d1' ? { kind: 'dimension', feature: 'd1', view: 'v1' } : null}
        viewAt={() => null}
        onHover={() => {}}
        onPick={() => {}}
        onDimensionDragStart={onDimensionDragStart}
        onDimensionDragMove={onDimensionDragMove}
      />,
    )
    const svg = container.querySelector('svg')!
    const parts = (svg.getAttribute('viewBox') ?? '').trim().split(/\s+/).map(Number)
    const expected = parts[2]! / RECT.width
    const pick = container.querySelector('[data-pick="d:d1"]')!
    fireEvent(pick, new MouseEvent('pointerdown', {
      bubbles: true, button: 0, clientX: 100, clientY: 100, buttons: 1,
    }))
    fireEvent(svg, new MouseEvent('pointermove', {
      bubbles: true, clientX: 130, clientY: 100, altKey: true,
    }))
    expect(onDimensionDragStart).toHaveBeenCalledTimes(1)
    expect(onDimensionDragMove).toHaveBeenCalledTimes(1)
    const [, options] = onDimensionDragMove.mock.calls[0] as [[number, number], DrawingSnapOptions]
    expect(options.alt).toBe(true)
    expect(options.mmPerPx).toBeCloseTo(expected, 9)
  })
})
