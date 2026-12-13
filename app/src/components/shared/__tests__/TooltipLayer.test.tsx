import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { TooltipLayer } from '../TooltipLayer'
import { parseTip } from '../tooltipText'
import { GizmoCornerButton } from '@/components/misc/GizmoCorner'
import ViewOptionsButton from '@/components/Viewport/ViewOptionsButton'
import homeIcon from '@/assets/icons/gizmo-home.svg'

afterEach(() => { vi.useRealTimers() })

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

    fireEvent.pointerOut(btn)
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(btn.getAttribute('title')).toBe('Dimension (D)')
  })

  it('ignores buttons that are not toolbar buttons', () => {
    vi.useFakeTimers()
    render(<><TooltipLayer /><button title="Plain">x</button></>)
    fireEvent.pointerOver(screen.getByRole('button'))
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.queryByRole('tooltip')).toBeNull()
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
