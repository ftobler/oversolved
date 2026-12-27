// The brand gallery shows the study alone: no page may draw the app's own marks.
import { describe, it, expect } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import Brand from '../Brand'

describe('Brand gallery', () => {
  it('has only the overview and the study', () => {
    const { container } = render(<MemoryRouter><Brand /></MemoryRouter>)
    const nav = within(screen.getByRole('navigation')).getAllByRole('button')
    expect(nav.map((b) => b.textContent)).toEqual(['Overview', 'Brand study'])

    fireEvent.click(screen.getByRole('button', { name: 'Brand study' }))
    expect(screen.getByTitle('Brand study').tagName).toBe('IFRAME')
    expect(screen.queryByText('App today')).toBeNull()
    expect(container.querySelector('.dl-today')).toBeNull()
  })
})
