import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { RebuildButton } from '@/components/rebuild/RebuildButton'
import { RebuildTimingPopover } from '@/components/rebuild/RebuildTimingPopover'

const sampleRows = [
  { id: 'sketch1', label: 'Sketch 1', ms: 2.3 },
  { id: 'extrude1', label: 'Extrude 1', ms: 1.1 },
]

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

  it('returns null when there are no rows', () => {
    const { container } = render(
      <RebuildTimingPopover
        timings={[]}
        isVisible
      />
    )
    expect(container.firstChild).toBeNull()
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

  it('shows nothing on hover when no timings exist', async () => {
    render(<RebuildButton {...baseProps} timings={[]} />)
    const button = screen.getByRole('button', { name: /Rebuild geometry/i })

    fireEvent.mouseEnter(button)

    expect(screen.queryByText('Rebuild Times')).not.toBeInTheDocument()
  })
})
