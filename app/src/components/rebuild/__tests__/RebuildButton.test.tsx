import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { RebuildButton } from '@/components/rebuild/RebuildButton'
import { TooltipLayer } from '@/components/shared/TooltipLayer'

const defaultProps = {
  timings: [],
  onClick: vi.fn(),
}

describe('RebuildButton', () => {
  it('renders rebuild icon', () => {
    render(<RebuildButton {...defaultProps} />)
    expect(screen.getByRole('button', { name: /Rebuild geometry/i })).toBeInTheDocument()
  })

  it('calls onClick when clicked', () => {
    const onClick = vi.fn()
    render(<RebuildButton {...defaultProps} onClick={onClick} />)
    fireEvent.click(screen.getByRole('button', { name: /Rebuild geometry/i }))
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('is disabled when isLoading is true', () => {
    render(<RebuildButton {...defaultProps} isLoading />)
    expect(screen.getByRole('button', { name: /Rebuild geometry/i })).toBeDisabled()
  })

  it('is disabled when disabled prop is true', () => {
    render(<RebuildButton {...defaultProps} disabled />)
    expect(screen.getByRole('button', { name: /Rebuild geometry/i })).toBeDisabled()
  })

  it('shows spinner when isLoading is true', () => {
    const { container } = render(<RebuildButton {...defaultProps} isLoading />)
    expect(container.querySelector('.rebuild-spinner')).toBeInTheDocument()
  })

  it('shows icon when not loading', () => {
    const { container } = render(<RebuildButton {...defaultProps} />)
    expect(container.querySelector('.rebuild-spinner')).not.toBeInTheDocument()
    expect(container.querySelector('.icon')).toBeInTheDocument()
  })

  // The container is one inline-flex row, so the DOM order is the visual order:
  // the total time first, the arrow right of it. A missing label must not turn
  // that into a bare button with a stray sibling.
  it('puts the total time left of the arrow, in that order', () => {
    const { container } = render(
      <RebuildButton {...defaultProps} timings={[{ id: 'ex1', label: 'Extrude 1', ms: 1000 }, { id: 'ex2', label: 'Extrude 2', ms: 740 }]} />,
    )
    const label = container.querySelector('.rebuild-time-label')
    expect(label).not.toBeNull()
    expect(label!.textContent).toBe('1.74s')
    expect(label!.nextElementSibling).toHaveClass('rebuild-button')
  })

  it('renders no time label when nothing has been timed', () => {
    const { container } = render(<RebuildButton {...defaultProps} />)
    expect(container.querySelector('.rebuild-time-label')).toBeNull()
    const row = container.querySelector('.rebuild-button-container') as HTMLElement
    expect(row.firstElementChild).toHaveClass('rebuild-button')
  })

  it('renders no time label when the rows total zero', () => {
    const { container } = render(
      <RebuildButton {...defaultProps} timings={[{ id: 'a1', label: 'A', ms: 0 }]} />,
    )
    expect(container.querySelector('.rebuild-time-label')).toBeNull()
  })

  // A hover-then-navigate-away can unmount while the 500ms hide delay is still
  // pending. Asserting a global clearTimeout was called proves nothing about
  // that timer; the cleanup must actually cancel the one hide work that was
  // scheduled, or it survives the unmount and later sets state on a gone
  // component. The fake-timer count is the observable.
  it('cancels the pending hide timer on unmount', () => {
    vi.useFakeTimers()
    try {
      const { unmount } = render(<RebuildButton {...defaultProps} />)
      const button = screen.getByRole('button', { name: /Rebuild geometry/i })
      fireEvent.mouseEnter(button)
      fireEvent.mouseLeave(button)  // schedules the 500ms hide

      const pending = vi.getTimerCount()
      expect(pending).toBeGreaterThan(0)

      unmount()

      expect(vi.getTimerCount()).toBe(pending - 1)
    } finally {
      vi.useRealTimers()
    }
  })

  // The button is the anchor, but the popover is drawn on the document body, so
  // the only thing tying the two together is the rect the helper is given.
  // jsdom reports zero rects; the stubs make the layout a known one.
  describe('placement', () => {
    const domRect = (r: { left: number; top: number; width: number; height: number }): DOMRect => ({
      ...r,
      x: r.left,
      y: r.top,
      right: r.left + r.width,
      bottom: r.top + r.height,
      toJSON: () => r,
    })

    function stubLayout(anchorLeft: number, anchorTop: number) {
      const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains('rebuild-timing-popover')) {
          return domRect({ left: 0, top: 0, width: 220, height: 320 })
        }
        return domRect({ left: anchorLeft, top: anchorTop, width: 100, height: 30 })
      })
      const width = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1000)
      const height = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800)
      return () => {
        rects.mockRestore()
        width.mockRestore()
        height.mockRestore()
      }
    }

    const propsWithEntries = {
      ...defaultProps,
      timings: [{ id: 'ex1', label: 'Extrude 1', ms: 12 }],
    }

    it('takes its left, top and cap from the helper', () => {
      const restore = stubLayout(600, 100)
      try {
        render(<RebuildButton {...propsWithEntries} />)
        fireEvent.mouseEnter(screen.getByRole('button', { name: /Rebuild geometry/i }))

        const popover = document.body.querySelector('.rebuild-timing-popover') as HTMLElement
        // Right-aligned at 700 + 8, so the 220 px box starts at 488; below the
        // 130 px bottom edge with the gap, and 654 px of window left under it.
        expect(popover.style.left).toBe('488px')
        expect(popover.style.top).toBe('138px')
        expect(popover.style.maxHeight).toBe('min(60vh, 654px)')
      } finally {
        restore()
      }
    })

    it('re-places when the window resizes', () => {
      const restore = stubLayout(800, 100)
      try {
        render(<RebuildButton {...propsWithEntries} />)
        fireEvent.mouseEnter(screen.getByRole('button', { name: /Rebuild geometry/i }))
        const popover = document.body.querySelector('.rebuild-timing-popover') as HTMLElement
        expect(popover.style.left).toBe('688px')

        // A narrower window clamps the same popover to the new right margin.
        vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(700)
        act(() => { window.dispatchEvent(new Event('resize')) })
        expect(popover.style.left).toBe('472px')
      } finally {
        restore()
      }
    })
  })

  // The hover hint lives in the timing popover header, not in a title: the two
  // surfaces would otherwise stack on the same hover, and the native title box
  // was the reported bug. A rebuild in flight disables the button, so the
  // container is what has to answer the hover.
  describe('hint surface', () => {
    it('shows the hint in the timing popover and leaves no native title', () => {
      const { container } = render(<><TooltipLayer /><RebuildButton {...defaultProps} /></>)
      const button = screen.getByRole('button', { name: /Rebuild geometry/i })
      expect(button).not.toHaveAttribute('title')
      expect(button).toHaveAttribute('aria-label', 'Rebuild geometry')

      fireEvent.mouseEnter(container.querySelector('.rebuild-button-container')!)

      const popover = document.body.querySelector('.rebuild-timing-popover') as HTMLElement
      expect(popover).not.toBeNull()
      expect(popover.textContent).toContain('Rebuild Times')
      expect(popover.textContent).toContain('click to rebuild, clears cache')
      // Exactly one hint surface: the layer draws nothing beside the popover.
      expect(screen.queryByRole('tooltip')).toBeNull()
    })

    it('still shows the hint while a rebuild has the button disabled', () => {
      const { container } = render(
        <>
          <TooltipLayer />
          <RebuildButton
            {...defaultProps}
            timings={[{ id: 'ex1', label: 'Extrude 1', ms: 12 }]}
            isLoading
          />
        </>,
      )
      const button = screen.getByRole('button', { name: /Rebuild geometry/i })
      expect(button).toBeDisabled()

      // A disabled button gets no pointer events; its container does.
      fireEvent.mouseEnter(container.querySelector('.rebuild-button-container')!)

      const popover = document.body.querySelector('.rebuild-timing-popover') as HTMLElement
      expect(popover.textContent).toContain('click to rebuild, clears cache')
      expect(screen.queryByRole('tooltip')).toBeNull()
    })
  })

  describe('validation badge', () => {
    const propsWithEntries = {
      ...defaultProps,
      timings: [{ id: 'ex1', label: 'Extrude 1', ms: 12 }],
    }

    it('renders green badge when validation passes', () => {
      render(
        <RebuildButton
          {...propsWithEntries}
          validation={{ level: 3, passed: true, diffs: {} }}
        />
      )
      // Force hover so popover is visible
      fireEvent.mouseEnter(screen.getByRole('button', { name: /Rebuild geometry/i }))
      const badge = screen.getByTestId('rebuild-validation-badge')
      expect(badge.getAttribute('data-validation-kind')).toBe('green')
    })

    it('renders yellow badge when validation is fp-only', () => {
      render(
        <RebuildButton
          {...propsWithEntries}
          validation={{ level: 2, passed: false, fp_only: true, diffs: {} }}
        />
      )
      fireEvent.mouseEnter(screen.getByRole('button', { name: /Rebuild geometry/i }))
      const badge = screen.getByTestId('rebuild-validation-badge')
      expect(badge.getAttribute('data-validation-kind')).toBe('yellow')
    })

    it('renders red badge when validation fails structurally', () => {
      render(
        <RebuildButton
          {...propsWithEntries}
          validation={{ level: 3, passed: false, diffs: { repo_ancestral: {} } }}
        />
      )
      fireEvent.mouseEnter(screen.getByRole('button', { name: /Rebuild geometry/i }))
      const badge = screen.getByTestId('rebuild-validation-badge')
      expect(badge.getAttribute('data-validation-kind')).toBe('red')
    })

    it('renders no badge when validation is not provided', () => {
      render(<RebuildButton {...propsWithEntries} />)
      fireEvent.mouseEnter(screen.getByRole('button', { name: /Rebuild geometry/i }))
      expect(screen.queryByTestId('rebuild-validation-badge')).toBeNull()
    })
  })
})
