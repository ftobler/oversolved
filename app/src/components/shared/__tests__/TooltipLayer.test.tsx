import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { TooltipLayer } from '../TooltipLayer'
import { parseTip } from '../tooltipText'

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
})
