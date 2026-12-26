// @vitest-environment jsdom
//
// The one outline of a thing a drag takes hold of: 5 screen pixels around it at
// every zoom, hollow, in the hover blue, and a circle around a single point.

import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { GrabOutline, type GrabShape } from '@/components/drawing/GrabOutline'
import { GRAB_OUTLINE_PX } from '@/components/drawing/grab'

function outline(of: GrabShape, mmPerPx: number) {
  const { container } = render(<svg><GrabOutline of={of} name="d1" paperHeight={297} mmPerPx={mmPerPx} /></svg>)
  const rect = container.querySelector('rect')!
  const number = (name: string) => Number(rect.getAttribute(name))
  return { rect, x: number('x'), y: number('y'), w: number('width'), h: number('height'), r: number('rx') }
}

const BOX: GrabShape = { centre: [100, 200], size: [30, 10], angle: 0 }

describe('grab outline', () => {
  it.each([0.5, 0.02])('stands 5 pixels off its box with a 5 pixel corner at %f mm per pixel', mmPerPx => {
    const pad = 5 * mmPerPx
    const { x, y, w, h, r } = outline(BOX, mmPerPx)
    expect(GRAB_OUTLINE_PX).toBe(5)
    expect(x).toBeCloseTo(85 - pad, 9)
    expect(y).toBeCloseTo(92 - pad, 9)
    expect(w).toBeCloseTo(30 + 2 * pad, 9)
    expect(h).toBeCloseTo(10 + 2 * pad, 9)
    expect(r).toBeCloseTo(pad, 9)
  })

  it('is a circle of 5 pixels around a point', () => {
    const { x, y, w, h, r } = outline({ at: [100, 200] }, 0.2)
    expect([x + r, y + r]).toEqual([100, 97])
    expect([w, h, r]).toEqual([2, 2, 1])
  })

  it('turns with a turned number, the other way round in the y-down svg', () => {
    expect(outline(BOX, 0.2).rect.hasAttribute('transform')).toBe(false)
    expect(outline({ ...BOX, angle: Math.PI / 2 }, 0.2).rect.getAttribute('transform')).toBe('rotate(-90 100 97)')
  })

  it('is a thin hollow line in the hover blue that takes no press', () => {
    const { rect } = outline(BOX, 0.2)
    expect(rect.getAttribute('fill')).toBe('none')
    expect(rect.getAttribute('stroke')).toBe('var(--hover-ink)')
    expect(rect.getAttribute('stroke-width')).toBe('1')
    expect(rect.getAttribute('vector-effect')).toBe('non-scaling-stroke')
    expect(rect.getAttribute('pointer-events')).toBe('none')
    expect(rect.hasAttribute('stroke-dasharray')).toBe(false)
  })
})
