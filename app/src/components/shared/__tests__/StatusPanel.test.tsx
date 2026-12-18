// The status card is the solve mark only: a null mark draws nothing, and a
// mark renders one glass card with its icon and status message.
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { StatusPanel } from '@/components/shared/StatusPanel'

describe('StatusPanel', () => {
  it('renders nothing when the mark is null', () => {
    const { container } = render(<StatusPanel mark={{ level: null, message: 'ok' }} />)
    expect(container).toBeEmptyDOMElement()
    expect(document.querySelector('.feature-status-panel')).toBeNull()
  })

  it('renders the mark and its message as a tinted glass card', () => {
    render(<StatusPanel mark={{ level: 'warning', message: 'the minimum web is below the kerf' }} />)
    const card = document.querySelector('.feature-status-panel') as HTMLElement
    expect(card).not.toBeNull()
    expect(card.classList.contains('glass-panel')).toBe(true)
    expect(card.classList.contains('feature-status-panel--warning')).toBe(true)
    expect(card.querySelector('.feature-status-icon--warning')).not.toBeNull()
    const message = screen.getByRole('status')
    expect(message.textContent).toBe('the minimum web is below the kerf')
    expect(message.classList.contains('status-message--warning')).toBe(true)
    expect(card.textContent).toBe('the minimum web is below the kerf')
  })
})
