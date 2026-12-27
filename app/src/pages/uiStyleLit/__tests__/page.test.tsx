// The Lit gallery shows each study card with its README, never the app's own
// drawing of the component beside it.
import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import UiStyleLit from '../UiStyleLit'
import { studyCards } from '../studyFiles'

describe('Lit gallery', () => {
  it('lists the sheets and every card, unmarked', () => {
    render(<MemoryRouter><UiStyleLit /></MemoryRouter>)
    const nav = within(screen.getByRole('navigation')).getAllByRole('button')
    expect(nav.map((b) => b.textContent)).toEqual(['Overview', 'Reconcile', 'Tokens', ...studyCards().map((c) => c.name)])
  })

  // The cover is a picture with no README; every other card has one.
  it.each(studyCards().map((c) => [c.name, c.readme !== null] as const))('shows %s as the study alone', (name, hasReadme) => {
    const { container } = render(<MemoryRouter initialEntries={[`/?c=${name}`]}><UiStyleLit /></MemoryRouter>)
    expect(screen.getByTitle(`${name} preview`).tagName).toBe('IFRAME')
    expect(container.querySelector('.dl-markdown') !== null).toBe(hasReadme)
    expect(screen.queryByText('App today')).toBeNull()
    expect(container.querySelector('.dl-today')).toBeNull()
  })
})
