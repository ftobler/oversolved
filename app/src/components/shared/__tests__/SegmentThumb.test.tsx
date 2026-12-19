// The shared sliding thumb: its hook measures the chosen segment and writes
// its box as custom properties on the track, and its sheet keeps the motion
// off first paint and under reduced motion. jsdom applies no layout or
// stylesheet, so segment offsets are stubbed on the prototype and the CSS is
// read from the sheet.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import type { ReactNode } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SegmentThumb, useSegmentThumb } from '../SegmentThumb'

const BOXES = [
  { left: 0, top: 0, width: 40, height: 28 },
  { left: 40, top: 0, width: 60, height: 28 },
  { left: 0, top: 28, width: 50, height: 28 },
]

const BOX_KEYS = {
  offsetLeft: 'left',
  offsetTop: 'top',
  offsetWidth: 'width',
  offsetHeight: 'height',
} as const

type BoxProperty = keyof typeof BOX_KEYS

interface TrackHarnessProps {
  activeIndex: number
  selector?: string
  resetKey?: string
  children?: ReactNode
}

function TrackHarness({ activeIndex, selector, resetKey, children }: TrackHarnessProps) {
  const trackRef = useRef<HTMLDivElement>(null)
  useSegmentThumb(trackRef, activeIndex, selector, resetKey)
  return (
    <div ref={trackRef} data-testid="track" className="segment-track">
      <SegmentThumb />
      {children ?? BOXES.map((box, i) => (
        <button
          key={i}
          type="button"
          role="tab"
          className="segment-item"
          data-left={box.left}
          data-top={box.top}
          data-width={box.width}
          data-height={box.height}
        >
          {`Segment ${i + 1}`}
        </button>
      ))}
    </div>
  )
}

let saved: Array<[BoxProperty, PropertyDescriptor | undefined]> = []
let frames: Map<number, FrameRequestCallback>
let nextFrame: number

function flushFrames() {
  const pending = [...frames.values()]
  frames.clear()
  for (const callback of pending) callback(0)
}

beforeEach(() => {
  saved = []
  for (const prop of Object.keys(BOX_KEYS) as BoxProperty[]) {
    const key = BOX_KEYS[prop]
    saved.push([prop, Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop)])
    Object.defineProperty(HTMLElement.prototype, prop, {
      configurable: true,
      get(this: HTMLElement) {
        return Number(this.dataset[key] ?? 0)
      },
    })
  }
  frames = new Map()
  nextFrame = 1
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextFrame++
    frames.set(id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames.delete(id)
  })
})

afterEach(() => {
  for (const [prop, descriptor] of saved) {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, prop, descriptor)
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[prop]
  }
  vi.unstubAllGlobals()
})

function trackStyle() {
  const track = screen.getByTestId('track')
  return {
    track,
    x: track.style.getPropertyValue('--thumb-x'),
    y: track.style.getPropertyValue('--thumb-y'),
    w: track.style.getPropertyValue('--thumb-w'),
    h: track.style.getPropertyValue('--thumb-h'),
  }
}

describe('SegmentThumb', () => {
  it('places the thumb on the chosen segment', () => {
    render(<TrackHarness activeIndex={1} />)
    const { track, x, y, w, h } = trackStyle()
    expect({ x, y, w, h }).toEqual({ x: '40px', y: '0px', w: '60px', h: '28px' })
    expect(track.dataset.thumbVisible).toBe('true')
  })

  it('rewrites the box when the chosen segment changes', () => {
    const { rerender } = render(<TrackHarness activeIndex={0} />)
    expect(trackStyle()).toMatchObject({ x: '0px', y: '0px', w: '40px', h: '28px' })

    rerender(<TrackHarness activeIndex={2} />)
    expect(trackStyle()).toMatchObject({ x: '0px', y: '28px', w: '50px', h: '28px' })

    rerender(<TrackHarness activeIndex={1} />)
    expect(trackStyle()).toMatchObject({ x: '40px', y: '0px', w: '60px', h: '28px' })
  })

  it('settles the first placement without data-thumb-ready, then sets it after a frame', () => {
    const { rerender } = render(<TrackHarness activeIndex={0} />)
    const { track } = trackStyle()
    expect(track.hasAttribute('data-thumb-ready')).toBe(false)
    expect(trackStyle().x).toBe('0px')

    act(() => flushFrames())
    expect(track.dataset.thumbReady).toBe('true')

    rerender(<TrackHarness activeIndex={1} />)
    expect(trackStyle().x).toBe('40px')
    expect(frames.size).toBe(0)
  })

  it('hides the thumb when no segment is chosen and places the first choice without a transition', () => {
    const { rerender } = render(<TrackHarness activeIndex={-1} />)
    const { track } = trackStyle()
    expect(track.dataset.thumbVisible).toBe('false')
    expect(track.hasAttribute('data-thumb-ready')).toBe(false)
    expect(frames.size).toBe(0)

    rerender(<TrackHarness activeIndex={2} />)
    expect(track.dataset.thumbVisible).toBe('true')
    expect(track.hasAttribute('data-thumb-ready')).toBe(false)
    expect(trackStyle()).toMatchObject({ x: '0px', y: '28px', w: '50px', h: '28px' })
    expect(frames.size).toBe(1)

    act(() => flushFrames())
    expect(track.dataset.thumbReady).toBe('true')

    rerender(<TrackHarness activeIndex={-1} />)
    expect(track.hasAttribute('data-thumb-ready')).toBe(false)
    rerender(<TrackHarness activeIndex={1} />)
    expect(track.hasAttribute('data-thumb-ready')).toBe(false)
    act(() => flushFrames())
    expect(track.dataset.thumbReady).toBe('true')
  })

  it('snaps without a transition when a reused track changes logical control', () => {
    const { rerender } = render(<TrackHarness activeIndex={0} resetKey="f1" />)
    act(() => flushFrames())
    const { track } = trackStyle()
    expect(track.dataset.thumbReady).toBe('true')

    rerender(<TrackHarness activeIndex={1} resetKey="f2" />)
    expect(track.hasAttribute('data-thumb-ready')).toBe(false)
    expect(trackStyle().x).toBe('40px')
    expect(frames.size).toBe(1)
    act(() => flushFrames())
    expect(track.dataset.thumbReady).toBe('true')

    rerender(<TrackHarness activeIndex={2} resetKey="f2" />)
    expect(track.dataset.thumbReady).toBe('true')
    expect(trackStyle().y).toBe('28px')
    expect(frames.size).toBe(0)
  })

  it('stays aria-hidden and leaves the tab and radio roles unchanged', () => {
    const { rerender } = render(<TrackHarness activeIndex={0} />)
    expect(screen.getAllByRole('tab')).toHaveLength(3)
    expect(screen.queryAllByRole('radio')).toHaveLength(0)
    const thumb = screen.getByTestId('track').querySelector('.segment-thumb')!
    expect(thumb).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByTestId('track').firstElementChild).toBe(thumb)

    rerender(<TrackHarness activeIndex={2} />)
    expect(screen.getAllByRole('tab')).toHaveLength(3)

    rerender(
      <TrackHarness activeIndex={0}>
        <label data-left="0" data-width="30" data-height="28">
          <input type="radio" name="choice" defaultChecked />
          <span>One</span>
        </label>
        <label data-left="30" data-width="30" data-height="28">
          <input type="radio" name="choice" />
          <span>Two</span>
        </label>
      </TrackHarness>,
    )
    expect(screen.getAllByRole('radio')).toHaveLength(2)
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
  })

  it('takes a segment selector so a non-segment control on the track is ignored', () => {
    render(
      <TrackHarness activeIndex={1} selector=".feature-field-tab">
        <button type="button" className="feature-field-tab" data-left="10" data-width="30" data-height="28">
          Front
        </button>
        <button type="button" className="feature-field-tab" data-left="40" data-width="30" data-height="28">
          Top
        </button>
        <button type="button" className="feature-field-select" data-left="200" data-width="80" data-height="28">
          Pick
        </button>
      </TrackHarness>,
    )
    expect(trackStyle()).toMatchObject({ x: '40px', y: '0px', w: '30px', h: '28px' })
  })

  it('dims the thumb when the selected segment toggles disabled without an index change', async () => {
    const track = (disabled: boolean) => (
      <TrackHarness activeIndex={0}>
        <button type="button" className="segment-item" disabled={disabled} data-left="0" data-width="30" data-height="28">
          One
        </button>
        <button type="button" className="segment-item" data-left="30" data-width="30" data-height="28">
          Two
        </button>
      </TrackHarness>
    )
    const { rerender } = render(track(false))
    expect(trackStyle().track.dataset.thumbDisabled).toBe('false')

    rerender(track(true))
    await waitFor(() => expect(trackStyle().track.dataset.thumbDisabled).toBe('true'))

    rerender(track(false))
    await waitFor(() => expect(trackStyle().track.dataset.thumbDisabled).toBe('false'))
  })

  it('follows a disabled radio inside the chosen label without an index change', async () => {
    const track = (disabled: boolean) => (
      <TrackHarness activeIndex={0}>
        <label className="segment-item" data-left="0" data-width="30" data-height="28">
          <input type="radio" name="choice" disabled={disabled} />
          <span>One</span>
        </label>
        <label className="segment-item" data-left="30" data-width="30" data-height="28">
          <input type="radio" name="choice" />
          <span>Two</span>
        </label>
      </TrackHarness>
    )
    const { rerender } = render(track(false))
    expect(trackStyle().track.dataset.thumbDisabled).toBe('false')

    rerender(track(true))
    await waitFor(() => expect(trackStyle().track.dataset.thumbDisabled).toBe('true'))

    rerender(track(false))
    await waitFor(() => expect(trackStyle().track.dataset.thumbDisabled).toBe('false'))
  })

  it('re-measures from the track observer when the layout changes', () => {
    const callbacks: ResizeObserverCallback[] = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) { callbacks.push(callback) }
      observe() {}
      unobserve() {}
      disconnect() {}
    })
    render(<TrackHarness activeIndex={0} />)
    expect(trackStyle()).toMatchObject({ x: '0px', w: '40px' })

    const first = screen.getByRole('tab', { name: 'Segment 1' })
    first.dataset.left = '12'
    first.dataset.width = '80'
    act(() => { callbacks[0]!([], {} as ResizeObserver) })
    expect(trackStyle()).toMatchObject({ x: '12px', w: '80px' })
  })
})

describe('SegmentThumb CSS', () => {
  const CSS = readFileSync(join(__dirname, '../SegmentThumb.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

  function rule(selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(CSS)
    expect(match, `${selector} rule`).not.toBeNull()
    return match![1]
  }

  it('positions the track and the full-height lit thumb', () => {
    expect(rule('.segment-track')).toMatch(/position:\s*relative/)
    const thumb = rule('.segment-track > .segment-thumb')
    expect(thumb).toMatch(/position:\s*absolute/)
    expect(thumb).toMatch(/transform:\s*translate\(var\(--thumb-x, 0px\), var\(--thumb-y, 0px\)\)/)
    expect(thumb).toMatch(/width:\s*var\(--thumb-w, 0px\)/)
    expect(thumb).toMatch(/height:\s*var\(--thumb-h, 0px\)/)
    expect(thumb).toMatch(/border-radius:\s*inherit/)
    expect(thumb).toMatch(/background:\s*linear-gradient\(var\(--control-top\), var\(--control-bottom\)\)/)
    expect(thumb).toMatch(/box-shadow:\s*var\(--shadow-lit\)/)
    expect(thumb).toMatch(/pointer-events:\s*none/)
    expect(thumb).not.toMatch(/transition\s*:/)
  })

  it('keeps segments above the thumb and fades their label colour in 0.2s', () => {
    const segment = rule('.segment-track > .segment-item')
    expect(segment).toMatch(/position:\s*relative/)
    expect(segment).toMatch(/transition:\s*color 0\.2s ease/)
    expect(CSS).not.toContain(':not(.segment-thumb)')
  })

  it('only turns the slide transition on after the ready attribute', () => {
    const ready = rule(".segment-track[data-thumb-ready='true'] > .segment-thumb")
    expect(ready).toMatch(/transition:\s*transform 0\.2s ease,\s*width 0\.2s ease,\s*height 0\.2s ease/)
    expect(CSS.match(/transition:\s*transform/g)).toHaveLength(1)
  })

  it('hides the thumb with no chosen segment and dims a disabled one', () => {
    expect(rule(".segment-track[data-thumb-visible='false'] > .segment-thumb")).toMatch(/visibility:\s*hidden/)
    expect(rule(".segment-track[data-thumb-disabled='true'] > .segment-thumb")).toMatch(/opacity:\s*0\.6/)
  })

  it('removes every transition under reduced motion', () => {
    const start = CSS.indexOf('@media (prefers-reduced-motion: reduce)')
    expect(start).toBeGreaterThanOrEqual(0)
    const reduced = CSS.slice(start)
    expect(reduced).toMatch(/transition:\s*none/)
    expect(reduced).toContain(".segment-track[data-thumb-ready='true'] > .segment-thumb")
    expect(reduced).toContain('.segment-track > .segment-item')
  })
})
