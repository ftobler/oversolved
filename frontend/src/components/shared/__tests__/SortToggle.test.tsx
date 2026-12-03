// The order switch: two named icon buttons whose pressed state is the mode, a
// thumb keyed off the mode for the slide, and a change only when the other
// position is chosen.
import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { SortToggle } from '@/components/shared/SortToggle'

const titles = { date: 'by date', custom: 'by hand' }

describe('SortToggle', () => {
  it('names both positions and presses the active one', () => {
    render(<SortToggle value="custom" onChange={() => {}} label="Entry order" titles={titles} />)
    expect(screen.getByRole('group', { name: 'Entry order' })).toHaveAttribute('data-mode', 'custom')
    expect(screen.getByRole('button', { name: 'Date' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'Custom' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Date' })).toHaveAttribute('title', 'by date')
  })

  it('reports the other position and ignores a click on the active one', () => {
    const onChange = vi.fn()
    render(<SortToggle value="date" onChange={onChange} label="Order" titles={titles} />)
    fireEvent.click(screen.getByRole('button', { name: 'Date' }))
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Custom' }))
    expect(onChange).toHaveBeenCalledWith('custom')
  })
})
