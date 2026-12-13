import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { RebuildButton } from '@/components/rebuild/RebuildButton'
import { RebuildTimingPopover } from '@/components/rebuild/RebuildTimingPopover'

const sampleRows = [
  { id: 'sketch1', label: 'Sketch 1', ms: 2.3 },
  { id: 'extrude1', label: 'Extrude 1', ms: 1.1 },
]

function popoverElement(): HTMLElement | null {
  return document.body.querySelector('.rebuild-timing-popover')
}

describe('RebuildTimingPopover', () => {
  it('returns null when not visible', () => {
    const { container } = render(
      <RebuildTimingPopover
        timings={sampleRows}
        isVisible={false}
      />
    )
    expect(container.firstChild).toBeNull()
  })

  it('still shows its header and hint when there are no rows yet', () => {
    render(
      <RebuildTimingPopover
        timings={[]}
        hint="click to rebuild, clears cache"
        isVisible
      />
    )
    expect(screen.getByText('Rebuild Times')).toBeInTheDocument()
    expect(screen.getByText('click to rebuild, clears cache')).toBeInTheDocument()
    // No rows means no Total line either, so the header is not a stub above an
    // empty body.
    expect(screen.queryByText('Total:')).toBeNull()
  })

  it('renders one row per timing when visible', () => {
    render(
      <RebuildTimingPopover
        timings={sampleRows}
        isVisible
      />
    )
    expect(screen.getByText('Rebuild Times')).toBeInTheDocument()
    expect(screen.getByText('Sketch 1:')).toBeInTheDocument()
    expect(screen.getByText('Extrude 1:')).toBeInTheDocument()
    expect(screen.getByText('2ms')).toBeInTheDocument()
    expect(screen.getByText('1ms')).toBeInTheDocument()
  })

  it('shows total at the bottom', () => {
    render(
      <RebuildTimingPopover
        timings={sampleRows}
        isVisible
      />
    )
    expect(screen.getByText('Total:')).toBeInTheDocument()
    expect(screen.getByText('3ms')).toBeInTheDocument()
  })

  it('formats seconds correctly', () => {
    render(
      <RebuildTimingPopover
        timings={[{ id: 'slow', label: 'Slow', ms: 1500 }]}
        isVisible
      />
    )
    expect(screen.getAllByText('1.50s').length).toBeGreaterThan(0)
  })
})

describe('RebuildTimingPopover portal and scrolling structure', () => {
  it('is a child of the document body, not of the button container', async () => {
    const { container } = render(
      <RebuildButton timings={sampleRows} onClick={vi.fn()} />,
    )
    fireEvent.mouseEnter(screen.getByRole('button', { name: /Rebuild geometry/i }))

    await waitFor(() => expect(popoverElement()).not.toBeNull())

    const popover = popoverElement()!
    expect(popover.parentElement).toBe(document.body)
    // A card clips its children, so the popover must not be one.
    expect(container.querySelector('.rebuild-timing-popover')).toBeNull()
    expect(container.querySelector('.rebuild-button-container')!.contains(popover)).toBe(false)
  })

  it('scrolls only the feature rows, between a fixed header and a fixed total', () => {
    render(<RebuildTimingPopover timings={sampleRows} isVisible />)

    const popover = popoverElement()!
    const header = popover.querySelector('.popover-header')!
    const rows = popover.querySelector('.popover-rows')!
    const total = popover.querySelector('.popover-total')!

    expect(rows.contains(screen.getByText('Sketch 1:'))).toBe(true)
    expect(rows.contains(screen.getByText('Extrude 1:'))).toBe(true)
    // The header and the Total sit outside the scroller, so they stay put.
    expect(header.contains(screen.getByText('Rebuild Times'))).toBe(true)
    expect(rows.contains(screen.getByText('Rebuild Times'))).toBe(false)
    expect(total.contains(screen.getByText('Total:'))).toBe(true)
    expect(rows.contains(screen.getByText('Total:'))).toBe(false)
    expect(rows.querySelectorAll('.stat-row').length).toBe(sampleRows.length)
  })

  it('keeps the hover bridge across the portal', () => {
    vi.useFakeTimers()
    try {
      render(<RebuildButton timings={sampleRows} onClick={vi.fn()} />)
      const button = screen.getByRole('button', { name: /Rebuild geometry/i })

      fireEvent.mouseEnter(button)
      const popover = popoverElement()!

      // Crossing from the button into the popover cancels the pending hide,
      // even though the popover is no longer a DOM descendant of the button.
      fireEvent.mouseLeave(button)
      fireEvent.mouseEnter(popover)
      act(() => { vi.advanceTimersByTime(600) })
      expect(popoverElement()).not.toBeNull()

      // Leaving the popover starts the hide again.
      fireEvent.mouseLeave(popover)
      act(() => { vi.advanceTimersByTime(600) })
      expect(popoverElement()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('RebuildButton with timing', () => {
  const baseProps = {
    timings: sampleRows,
    onClick: vi.fn(),
  }

  it('shows popover on hover', async () => {
    const { container } = render(<RebuildButton {...baseProps} />)
    const button = container.querySelector('.rebuild-button')
    expect(button).toBeInTheDocument()

    fireEvent.mouseEnter(button!)

    await waitFor(() => {
      expect(screen.getByText('Rebuild Times')).toBeInTheDocument()
    })
  })

  it('hides popover after 500ms delay on unhover', async () => {
    render(<RebuildButton {...baseProps} />)
    const button = screen.getByRole('button', { name: /Rebuild geometry/i })

    fireEvent.mouseEnter(button)
    await waitFor(() => {
      expect(screen.getByText('Rebuild Times')).toBeInTheDocument()
    })

    fireEvent.mouseLeave(button)

    expect(screen.getByText('Rebuild Times')).toBeInTheDocument()

    await waitFor(() => {
      expect(screen.queryByText('Rebuild Times')).not.toBeInTheDocument()
    }, { timeout: 1000 })
  })

  it('shows only the hint on hover when no timings exist', async () => {
    render(<RebuildButton {...baseProps} timings={[]} />)
    const button = screen.getByRole('button', { name: /Rebuild geometry/i })

    fireEvent.mouseEnter(button)

    expect(screen.getByText('Rebuild Times')).toBeInTheDocument()
    expect(screen.getByText('click to rebuild, clears cache')).toBeInTheDocument()
    expect(screen.queryByText('Total:')).toBeNull()
  })
})
