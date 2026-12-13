// The header's logo names itself with the copyright note. That note used to
// draw as the browser's native title box; it is the styled tip now, and it sits
// under the wordmark's line so it never covers the breadcrumb beside it.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import AppHeader from '../AppHeader'
import { TooltipLayer } from '@/components/shared/TooltipLayer'

const COPYRIGHT = 'Copyright 2026 - Oversolved'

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

describe('AppHeader logo hint', () => {
  it('shows exactly the copyright note in the styled tip, clear of the breadcrumb', () => {
    vi.useFakeTimers()
    render(
      <MemoryRouter initialEntries={['/workspaces']}>
        <TooltipLayer />
        <AppHeader breadcrumb={<nav className="breadcrumb">Workspace</nav>} />
      </MemoryRouter>,
    )

    const logo = document.querySelector('.logo') as HTMLElement
    const breadcrumb = document.querySelector('.breadcrumb') as HTMLElement
    expect(logo).not.toBeNull()
    expect(breadcrumb).not.toBeNull()
    expect(logo.getAttribute('title')).toBe(COPYRIGHT)

    vi.spyOn(logo, 'getBoundingClientRect')
      .mockReturnValue(rect({ left: 40, top: 8, width: 22, height: 36 }))
    vi.spyOn(breadcrumb, 'getBoundingClientRect')
      .mockReturnValue(rect({ left: 64, top: 8, width: 200, height: 32 }))

    fireEvent.pointerOver(logo)
    expect(logo.hasAttribute('title')).toBe(false)
    act(() => { vi.advanceTimersByTime(300) })

    const tip = screen.getByRole('tooltip')
    expect(tip.textContent).toBe(COPYRIGHT)
    expect(tip).toHaveAttribute('data-placement', 'below')
    // Under the wordmark and its own line, past the trail's bottom edge.
    expect(parseFloat(tip.style.top)).toBe(44 + 6)
    expect(parseFloat(tip.style.top)).toBeGreaterThan(8 + 32)

    fireEvent.pointerOut(logo)
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(logo.getAttribute('title')).toBe(COPYRIGHT)
  })
})
