// The OS mark is drawn, not typeset. Its letters are a mask with the slash cut
// out, so the slash shows whatever surface is behind it and the layers are
// cut once (no antialiasing fringe); each instance masks by its own id so two
// marks on one page never share one.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render } from '@testing-library/react'
import {
  BRAND_GREEN,
  BRAND_GREEN_HOVER,
  BRAND_PINK,
  BRAND_PINK_HOVER,
  BrandLoadingMark,
  BrandMark,
  MonoBrandMark,
} from '@/components/brand/BrandMark'
import { WAVE_LIFT_EMPTY, WAVE_LIFT_FULL, waveLift } from '@/components/brand/waveLift'
import { OS_VIEWBOX } from '@/components/brand/osGlyphs'

const MARK_CSS = readFileSync(join(__dirname, '../BrandMark.css'), 'utf8')

function fills(root: Element): string[] {
  return [...root.querySelectorAll('rect, path')].map(r => r.getAttribute('fill') ?? '')
}

describe('BrandMark', () => {
  it('keeps the study colours and the hover pair', () => {
    expect([BRAND_GREEN, BRAND_PINK]).toEqual(['#81c784', '#f06292'])
    expect([BRAND_GREEN_HOVER, BRAND_PINK_HOVER]).toEqual(['#c7c781', '#dd62f0'])
  })

  it('is decorative, so the label of whatever holds it is the accessible name', () => {
    const { container } = render(<BrandMark />)
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  })

  it('masks every instance by its own id, and clips nothing', () => {
    const { container } = render(
      <>
        <BrandMark />
        <BrandMark hover />
        <BrandLoadingMark progress={0} />
      </>,
    )
    expect(container.querySelector('clipPath')).toBeNull()
    const ids = [...container.querySelectorAll('mask')].map(m => m.id)
    expect(ids).toHaveLength(3)
    expect(new Set(ids).size).toBe(3)
    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z0-9_-]+$/)
      expect(container.querySelector(`[mask="url(#${id})"]`)).not.toBeNull()
    }
  })

  it('cuts the slash out of the letters instead of painting it', () => {
    for (const mark of [<BrandMark key="s" />, <BrandLoadingMark key="w" progress={0.5} />]) {
      const { container, unmount } = render(mark)
      const mask = container.querySelector('mask')!
      // White letters, a black slash: the slash is a hole in the mark.
      expect(fills(mask)).toEqual(['#fff', '#000'])
      // Outside the mask no layer is the slash's colour; the surface shows.
      const painted = fills(container.querySelector('svg > g')!)
      expect(painted).not.toContain('#000')
      expect(painted.every(f => !/^#0a0a0b$/i.test(f))).toBe(true)
      unmount()
    }
  })

  it('lays the hover colours under two shutters only when asked', () => {
    const plain = render(<BrandMark />).container
    expect(fills(plain)).not.toContain(BRAND_GREEN_HOVER)
    expect(plain.querySelector('.brand-shutter')).toBeNull()

    const hover = render(<BrandMark hover />).container
    expect(fills(hover)).toEqual(expect.arrayContaining([BRAND_GREEN_HOVER, BRAND_PINK_HOVER]))
    const shutters = hover.querySelectorAll('.brand-shutter-green rect, .brand-shutter-pink rect')
    expect(shutters).toHaveLength(2)
    // Each shutter reaches the centre line, so its edge never sits on the
    // cut's edge with the hover colour showing through beside it.
    for (const rect of shutters) expect(rect.getAttribute('height')).toBe('300')
  })

  it('slides the shutters on the host hover, pink first, and stills them without motion', () => {
    expect(MARK_CSS).toMatch(/\.brand-mark-host:hover \.brand-shutter/)
    expect(MARK_CSS).toMatch(/\.brand-shutter-green\s*\{\s*transition-delay:\s*0\.\d+s;/)
    expect(MARK_CSS).not.toMatch(/\.brand-shutter-pink\s*\{[^}]*transition-delay/)
    const reduced = MARK_CSS.slice(MARK_CSS.indexOf('prefers-reduced-motion'))
    expect(reduced).toMatch(/\.brand-shutter\s*\{\s*transition:\s*none;/)
    expect(reduced).toMatch(/\.brand-wave-flow\s*\{\s*animation:\s*none;/)
  })
})

describe('MonoBrandMark', () => {
  it('paints one white plate across the viewBox, cut by the letter mask', () => {
    const { getByTestId } = render(<MonoBrandMark />)
    const svg = getByTestId('brand-mono-mark')
    expect(svg).toHaveAttribute('aria-hidden', 'true')

    // The mask is the shared one: white letters with the slash cut black.
    const mask = svg.querySelector('mask')!
    expect(fills(mask)).toEqual(['#fff', '#000'])

    // Outside it exactly one rect paints, white, and it is cut by that mask.
    const plates = [...svg.querySelectorAll('rect')].filter(r => r.closest('mask') === null)
    expect(plates).toHaveLength(1)
    expect(plates[0]).toHaveAttribute('fill', '#fff')
    expect(plates[0].getAttribute('mask')).toBe(`url(#${mask.id})`)
    const [x, y, width, height] = OS_VIEWBOX.split(' ')
    expect(plates[0]).toHaveAttribute('x', x)
    expect(plates[0]).toHaveAttribute('y', y)
    expect(plates[0]).toHaveAttribute('width', width)
    expect(plates[0]).toHaveAttribute('height', height)
  })

  it('uses no brand colour, so it reads on any surface', () => {
    const { container } = render(<MonoBrandMark />)
    const painted = fills(container.querySelector('svg')!)
    for (const colour of [BRAND_GREEN, BRAND_PINK, BRAND_GREEN_HOVER, BRAND_PINK_HOVER]) {
      expect(painted).not.toContain(colour)
    }
  })

  it('lays the coloured halves under a white cover only when asked for hover', () => {
    const plain = render(<MonoBrandMark />).container
    expect(plain.querySelector('.brand-mono-cover')).toBeNull()

    const { container } = render(<MonoBrandMark hover />)
    const svg = container.querySelector('svg')!
    const painted = fills(svg)
    expect(painted).toContain(BRAND_GREEN)
    expect(painted).toContain(BRAND_PINK)
    // The cover is the white plate over both halves, cut by the same mask.
    // It must come after the halves inside the masked group, or it would be
    // painted under them and would not cover them.
    const cover = svg.querySelector('.brand-mono-cover')!
    expect(cover).toHaveAttribute('fill', '#fff')
    const group = cover.parentElement!
    expect(group).toHaveAttribute('mask', expect.stringMatching(/^url\(#/))
    expect(group.lastElementChild).toBe(cover)
    expect(MARK_CSS).toMatch(/\.brand-mark:hover \.brand-mono-cover\s*\{[^}]*opacity:\s*0;/)
    const reduced = MARK_CSS.slice(MARK_CSS.indexOf('prefers-reduced-motion'))
    expect(reduced).toMatch(/\.brand-mono-cover\s*\{[^}]*transition:\s*none;/)
  })

  it('masks each instance by its own id', () => {
    const { container } = render(
      <>
        <MonoBrandMark />
        <MonoBrandMark />
      </>,
    )
    const ids = [...container.querySelectorAll('mask')].map(m => m.id)
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
    for (const id of ids) {
      expect(id).toMatch(/^os-mono-[A-Za-z0-9_-]+$/)
      expect(container.querySelector(`[mask="url(#${id})"]`)).not.toBeNull()
    }
  })
})

describe('BrandLoadingMark progress', () => {
  function lift(progress: number): string {
    const { getByTestId, unmount } = render(<BrandLoadingMark progress={progress} />)
    const transform = getByTestId('brand-wave-rise').style.transform
    unmount()
    return transform
  }

  it('sets the wave height from the progress and nothing else', () => {
    expect(lift(0)).toBe(`translateY(-${WAVE_LIFT_EMPTY}px)`)
    expect(lift(0.5)).toBe(`translateY(-${(WAVE_LIFT_EMPTY + WAVE_LIFT_FULL) / 2}px)`)
    expect(lift(1)).toBe(`translateY(-${WAVE_LIFT_FULL}px)`)
    // The rise has no animation or transition of its own: the gauge eases it
    // per frame. Only the teeth flow freely.
    expect(MARK_CSS).not.toMatch(/@keyframes brand-wave-rise/)
    expect(MARK_CSS).not.toMatch(/\.brand-wave-rise\s*\{/)
  })

  it('shows whole teeth inside the letters when empty and clears them when full', () => {
    // Teeth span y 150 to 170 unlifted; the letters span y 60.5 to 140.5.
    const [tipsEmpty, rootsEmpty] = [150 - WAVE_LIFT_EMPTY, 170 - WAVE_LIFT_EMPTY]
    expect(tipsEmpty).toBeGreaterThanOrEqual(60.5)
    expect(rootsEmpty).toBeLessThanOrEqual(140.5)
    expect(170 - WAVE_LIFT_FULL).toBeLessThanOrEqual(60.5)
  })

  it('clamps out-of-range and non-finite progress', () => {
    expect(waveLift(-1)).toBe(WAVE_LIFT_EMPTY)
    expect(waveLift(2)).toBe(WAVE_LIFT_FULL)
    expect(waveLift(Number.NaN)).toBe(WAVE_LIFT_EMPTY)
  })
})
