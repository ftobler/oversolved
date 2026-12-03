// The brand study reduced the splash to the triangle-wave mark and one label:
// no title, no spinner, and a label that names the stage without a
// percentage. Nothing on it is typeset in the brand face, so nothing waits
// for a font.
import { describe, it, expect, afterEach } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import SplashScreen from '@/components/SplashScreen'
import {
  reportOccCompiling,
  reportOccDownload,
  reportOccReady,
  resetOccLoadProgress,
} from '@/kernel/occ/loadProgress'
import { WAVE_LIFT_FULL } from '@/components/brand/waveLift'

describe('SplashScreen', () => {
  afterEach(() => {
    act(() => resetOccLoadProgress())
  })

  it('shows the loading mark and the label, with no title or spinner', () => {
    render(<SplashScreen debugHold />)
    expect(screen.getByTestId('brand-loading-mark')).toBeInTheDocument()
    expect(screen.queryByTestId('brand-mark')).toBeNull()
    expect(screen.queryByRole('heading')).toBeNull()
    expect(document.querySelector('.md3-spinner-container')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent(/^Loading solvers\.\.\.$/)
  })

  it('raises the wave with the load and only with the load', () => {
    render(<SplashScreen debugHold />)
    const rise = () => screen.getByTestId('brand-wave-rise').style.transform
    const atIdle = rise()

    act(() => reportOccDownload(50, 100))
    const halfway = rise()
    expect(halfway).not.toBe(atIdle)

    // The same report again leaves the wave where it is: nothing moves it but
    // progress.
    act(() => reportOccDownload(50, 100))
    expect(rise()).toBe(halfway)

    act(() => reportOccReady())
    expect(rise()).toBe(`translateY(-${WAVE_LIFT_FULL}px)`)
  })

  it('names each load stage without a percentage', () => {
    render(<SplashScreen debugHold />)

    act(() => reportOccDownload(50, 100))
    expect(screen.getByRole('status')).toHaveTextContent(/^Loading geometry kernel$/)

    act(() => reportOccCompiling())
    expect(screen.getByRole('status')).toHaveTextContent(/^Compiling geometry kernel$/)
  })
})
