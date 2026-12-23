// @vitest-environment jsdom
//
// In anchor mode the canvas reports the pointer point with the pick, lights
// only the resolved pick, as the plain hover does, and draws a non-scaling
// dot for a point anchor.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import type { DrawingAnchorHover, DrawingAnchorResult, DrawingPickInfo } from '@/drawing/engine'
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

const GROUPS = [
  {
    key: 'view:v1',
    rev: '1',
    svg: [
      '<g data-group="view:v1" transform="matrix(1 0 0 -1 0 297)">',
      '<line data-pick="e:v1:q" x1="10" y1="20" x2="80" y2="20" fill="none" stroke="currentColor" stroke-width="0.5" />',
      '</g>',
    ].join(''),
  },
]

const PICK_INFO: Record<string, DrawingPickInfo> = {
  'e:v1:q': { kind: 'edge', view: 'v1', minted: 'q' },
}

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

function result(overrides: Partial<DrawingAnchorResult> = {}): DrawingAnchorResult {
  return {
    anchor: { ref: 'q', role: 'whole' },
    view: 'v1',
    source: 'part-1',
    generation: 'g1',
    shape: 'line',
    ...overrides,
  }
}

function renderCanvas(
  overrides: Partial<Parameters<typeof DrawingCanvas>[0]> = {},
): ReturnType<typeof render> {
  return render(
    <DrawingCanvas
      groups={GROUPS}
      paper={PAPER}
      hovered={null}
      selection={[]}
      pickInfo={pick => PICK_INFO[pick] ?? null}
      viewAt={() => null}
      onHover={() => {}}
      onPick={() => {}}
      {...overrides}
    />,
  )
}

beforeEach(() => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => RECT)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('drawing canvas anchor hover', () => {
  it('reports the pick and sheet point on pointer move in anchor mode', () => {
    const onHover = vi.fn()
    const { container } = renderCanvas({ onHover, onAnchorPick: () => {} })
    const svg = container.querySelector('svg')!
    const edge = container.querySelector('.drawing-visible [data-pick="e:v1:q"]')!
    const [clientX, clientY] = clientForSheet(svg, 37, 52)
    edge.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX, clientY }))

    expect(onHover).toHaveBeenCalledTimes(1)
    const [pick, at] = onHover.mock.calls[0] as [string, [number, number]]
    expect(pick).toBe('e:v1:q')
    expect(at[0]).toBeCloseTo(37, 4)
    expect(at[1]).toBeCloseTo(52, 4)
  })

  it('lights only the anchor pick in the injected style', () => {
    const hover: DrawingAnchorHover = { pick: 'e:v1:q', result: result() }
    const { container } = renderCanvas({ anchorHover: hover })
    const style = container.querySelector('style')?.textContent ?? ''

    expect(style).toContain('.drawing-visible [data-pick="e:v1:q"][stroke]:not([stroke="none"]) { stroke: var(--hover-ink) !important; }')
    expect(style).not.toContain('[data-group="view:v1"]')
  })

  it('draws a point dot for a point role and none for a whole role', () => {
    const pointResult = result({
      anchor: { ref: 'q', role: 'mid' },
      point: [30, 40],
    })
    const { container, rerender } = renderCanvas({
      anchorHover: { pick: 'e:v1:q', result: pointResult },
    })
    const dot = container.querySelector('.drawing-anchor-dot')
    expect(dot).not.toBeNull()
    expect(Number(dot?.getAttribute('cx'))).toBe(30)
    expect(Number(dot?.getAttribute('cy'))).toBe(40)
    expect(Number(dot?.getAttribute('r'))).toBeGreaterThan(0)

    const wholeResult = result({
      anchor: { ref: 'q', role: 'whole' },
      point: [30, 40],
    })
    rerender(
      <DrawingCanvas
        groups={GROUPS}
        paper={PAPER}
        hovered={null}
        selection={[]}
        pickInfo={pick => PICK_INFO[pick] ?? null}
        viewAt={() => null}
        onHover={() => {}}
        onPick={() => {}}
        anchorHover={{ pick: 'e:v1:q', result: wholeResult }}
      />,
    )
    expect(container.querySelector('.drawing-anchor-dot')).toBeNull()
  })

  it('draws the dot at a leader tip, not at the middle of the whole element', () => {
    const leader = result({ point: [45, 20], tip: [12, 20] })
    const { container } = renderCanvas({ anchorHover: { pick: 'e:v1:q', result: leader } })
    const dot = container.querySelector('.drawing-anchor-dot')
    expect(Number(dot?.getAttribute('cx'))).toBe(12)
    expect(Number(dot?.getAttribute('cy'))).toBe(20)
  })

  it('lights only the hovered element outside anchor mode too', () => {
    const { container } = renderCanvas({ hovered: 'e:v1:q' })
    const style = container.querySelector('style')?.textContent ?? ''

    expect(style).toContain('.drawing-visible [data-pick="e:v1:q"][stroke]:not([stroke="none"]) { stroke: var(--hover-ink) !important; }')
    expect(style).not.toContain('[data-group="view:v1"]')
    expect(style.match(/stroke: var\(--hover-ink\)/g)).toHaveLength(1)
  })
})
