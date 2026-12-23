import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { TooltipLayer } from '../TooltipLayer'
import { parseTip } from '../tooltipText'
import { GizmoCornerButton } from '@/components/misc/GizmoCorner'
import ViewOptionsButton from '@/components/Viewport/ViewOptionsButton'
import homeIcon from '@/assets/icons/gizmo-home.svg'

afterEach(() => { vi.useRealTimers() })

function rect(r: { left: number; top: number; width: number; height: number }): DOMRect {
  return {
    ...r,
    x: r.left,
    y: r.top,
    right: r.left + r.width,
    bottom: r.top + r.height,
    toJSON: () => r,
  }
}

describe('parseTip', () => {
  it('pulls a trailing parenthesised shortcut out of the label', () => {
    expect(parseTip('Dimension (D)')).toEqual({ label: 'Dimension', shortcut: 'D' })
    expect(parseTip('Add Extrude (E)')).toEqual({ label: 'Add Extrude', shortcut: 'E' })
  })

  it('leaves a title without a shortcut whole', () => {
    expect(parseTip('Sketch mode')).toEqual({ label: 'Sketch mode', shortcut: null })
  })
})

describe('TooltipLayer', () => {
  it('replaces the native title with the styled tip after the delay and hands the title back on leave', () => {
    vi.useFakeTimers()
    render(<><TooltipLayer /><button className="editor-btn" title="Dimension (D)">x</button></>)
    const btn = screen.getByRole('button')

    fireEvent.pointerOver(btn)
    // The native tip must not draw beside ours.
    expect(btn.hasAttribute('title')).toBe(false)
    expect(screen.queryByRole('tooltip')).toBeNull()

    act(() => { vi.advanceTimersByTime(300) })
    const tip = screen.getByRole('tooltip')
    expect(tip.textContent).toContain('Dimension')
    expect(tip.querySelector('.tooltip-key')?.textContent).toBe('D')
    expect(tip).toHaveAttribute('data-placement', 'below')

    fireEvent.pointerOut(btn)
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(btn.getAttribute('title')).toBe('Dimension (D)')
  })

  // A click may unmount the very button it lands on (Edit section in the cube's
  // corner), and a removed element reports no pointerout.
  it('drops the tip of a control its own click removed, on the next move', () => {
    vi.useFakeTimers()
    const page = (button: boolean) => <><TooltipLayer /><p>model</p>{button && <button data-tip="Edit section">x</button>}</>
    const { rerender } = render(page(true))
    fireEvent.pointerOver(screen.getByRole('button'))
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.getByRole('tooltip')).toBeInTheDocument()

    rerender(page(false))
    fireEvent.pointerOver(screen.getByText('model'))
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('opens no tip for a control removed before the delay ran out', () => {
    vi.useFakeTimers()
    const page = (button: boolean) => <><TooltipLayer />{button && <button data-tip="Edit section">x</button>}</>
    const { rerender } = render(page(true))
    fireEvent.pointerOver(screen.getByRole('button'))
    rerender(page(false))
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  // The class list is gone: every element that names itself takes the styled
  // tip, so a new button cannot fall back to the native box by accident.
  it('serves a button with an arbitrary class', () => {
    vi.useFakeTimers()
    render(<><TooltipLayer /><button className="some-new-row-action" title="Rename workspace">x</button></>)
    const btn = screen.getByRole('button')

    fireEvent.pointerOver(btn)
    expect(btn.hasAttribute('title')).toBe(false)
    act(() => { vi.advanceTimersByTime(300) })

    expect(screen.getByRole('tooltip').textContent).toContain('Rename workspace')
    fireEvent.pointerOut(btn)
    expect(btn.getAttribute('title')).toBe('Rename workspace')
  })

  it('serves a title on a span, such as a truncated name', () => {
    vi.useFakeTimers()
    render(
      <>
        <TooltipLayer />
        <span title="A document name too long for the card">A document name...</span>
      </>,
    )

    fireEvent.pointerOver(screen.getByText('A document name...'))
    act(() => { vi.advanceTimersByTime(300) })

    expect(screen.getByRole('tooltip').textContent).toContain('A document name too long for the card')
  })

  it('leaves a data-native-tip element to the browser and opens nothing', () => {
    vi.useFakeTimers()
    render(<><TooltipLayer /><button data-native-tip title="Native">x</button></>)
    const btn = screen.getByRole('button')

    fireEvent.pointerOver(btn)
    act(() => { vi.advanceTimersByTime(1000) })

    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(btn.getAttribute('title')).toBe('Native')
  })

  // A control may re-write its title while the pointer rests on it (the tree's
  // eye flips Hide/Show). The layer must take the attribute off again, show the
  // new word, and leave the new word behind rather than the stale first one.
  it('keeps the shown label current while hovered and restores the latest one', async () => {
    vi.useFakeTimers()
    render(<><TooltipLayer /><button title="Hide">x</button></>)
    const btn = screen.getByRole('button')

    fireEvent.pointerOver(btn)
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.getByRole('tooltip').textContent).toBe('Hide')

    await act(async () => { btn.setAttribute('title', 'Show') })

    expect(screen.getByRole('tooltip').textContent).toBe('Show')
    expect(btn.hasAttribute('title')).toBe(false)

    fireEvent.pointerOut(btn)
    expect(btn.getAttribute('title')).toBe('Show')
  })

  // The feature tree's rows and the Parts card sit low in the column: a tip
  // with no room under its anchor has to go above, not off the window.
  it('flips above the anchor when there is no room below', () => {
    vi.useFakeTimers()
    const height = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(100)
    // The tip is 30px tall here, so its own height is part of the flip decision.
    const tipHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(30)
    try {
      render(<><TooltipLayer /><button title="Row action">x</button></>)
      const btn = screen.getByRole('button')
      vi.spyOn(btn, 'getBoundingClientRect')
        .mockReturnValue(rect({ left: 10, top: 70, width: 20, height: 24 }))

      fireEvent.pointerOver(btn)
      act(() => { vi.advanceTimersByTime(300) })

      const tip = screen.getByRole('tooltip')
      expect(tip).toHaveAttribute('data-placement', 'above')
      // Above the anchor with the gap, by the tip's own height.
      expect(parseFloat(tip.style.top)).toBe(70 - 6 - 30)
    } finally {
      tipHeight.mockRestore()
      height.mockRestore()
    }
  })

  // The gizmo's corner buttons name themselves through data-tip (an existing
  // TIP_TARGET member), so the layer serves them without a class list and
  // without a native title that would draw a second, unstyled tip.
  it('draws the Home corner button its styled tip and keeps no native title', () => {
    vi.useFakeTimers()
    render(<><TooltipLayer /><GizmoCornerButton label="Home" icon={homeIcon} onClick={() => {}} /></>)
    const button = screen.getByRole('button', { name: 'Home' })
    expect(button.hasAttribute('title')).toBe(false)

    fireEvent.pointerOver(button)
    act(() => { vi.advanceTimersByTime(300) })

    const tip = screen.getByRole('tooltip')
    expect(tip.textContent).toContain('Home')
    expect(button.hasAttribute('title')).toBe(false)
  })

  it('draws the View options corner button its styled tip and keeps no native title', () => {
    vi.useFakeTimers()
    render(<><TooltipLayer /><ViewOptionsButton /></>)
    const button = screen.getByRole('button', { name: 'View options' })
    expect(button.hasAttribute('title')).toBe(false)

    fireEvent.pointerOver(button)
    act(() => { vi.advanceTimersByTime(300) })

    const tip = screen.getByRole('tooltip')
    expect(tip.textContent).toContain('View options')
    expect(button.hasAttribute('title')).toBe(false)
  })
})
