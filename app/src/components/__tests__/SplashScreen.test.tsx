// The splash is the triangle-wave mark and one label: no title, no spinner,
// and a label that names the stage without a percentage. The wave height is
// the gauge: it creeps on a fake floor, follows real progress past it, fills
// the last stretch only in the timed finish once the kernel is ready, and the
// splash stays until the full mark has been seen.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import SplashScreen from '@/components/SplashScreen'
import {
  reportOccCompiling,
  reportOccDownload,
  resetOccLoadProgress,
} from '@/kernel/occ/loadProgress'
import {
  markAnchorReady,
  markAnchorStarted,
  markSolverReady,
  markSolverStarted,
  resetKernelReady,
} from '@/kernel/worker/kernelReady'
import { resetBootAssetsForTest, startBootAssetPreload } from '@/stores/bootAssets'
import { WAVE_LIFT_EMPTY, WAVE_LIFT_FULL } from '@/components/brand/waveLift'
import {
  FINISH_FROM,
  SPLASH_FINISH_MS,
  SPLASH_FULL_LINGER_MS,
} from '@/components/brand/splashGauge'

// The lift a fill fraction maps to.
function liftAt(fill: number): number {
  return WAVE_LIFT_EMPTY + (WAVE_LIFT_FULL - WAVE_LIFT_EMPTY) * fill
}

// The wave's lift in viewBox units, read back from its inline transform.
function lift(): number {
  const transform = screen.getByTestId('brand-wave-rise').style.transform
  return -Number(/translateY\((-?[\d.]+)px\)/.exec(transform)![1])
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
})

afterEach(() => {
  act(() => {
    resetOccLoadProgress()
    resetKernelReady()
    resetBootAssetsForTest()
  })
  vi.useRealTimers()
})

describe('SplashScreen', () => {
  it('shows the loading mark and the label, with no title or spinner', () => {
    render(<SplashScreen debugHold />)
    expect(screen.getByTestId('brand-loading-mark')).toBeInTheDocument()
    expect(screen.queryByTestId('brand-mark')).toBeNull()
    expect(screen.queryByRole('heading')).toBeNull()
    expect(document.querySelector('.md3-spinner-container')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent(/^Loading solvers\.\.\.$/)
  })

  it('names each load stage without a percentage', () => {
    render(<SplashScreen debugHold />)

    act(() => reportOccDownload(50, 100))
    expect(screen.getByRole('status')).toHaveTextContent(/^Loading geometry kernel$/)

    act(() => reportOccCompiling())
    expect(screen.getByRole('status')).toHaveTextContent(/^Compiling geometry kernel$/)
  })

  it('creeps on the fake floor while nothing reports, without filling', () => {
    render(<SplashScreen debugHold />)
    advance(16)
    const early = lift()
    expect(early).toBeGreaterThanOrEqual(WAVE_LIFT_EMPTY)
    advance(1500)
    const later = lift()
    expect(later).toBeGreaterThan(early)
    advance(60_000)
    expect(lift()).toBeLessThanOrEqual(liftAt(FINISH_FROM) + 1e-9)
  })

  it('follows real progress ahead of the fake floor', () => {
    render(<SplashScreen debugHold />)
    advance(16)
    act(() => reportOccCompiling())
    advance(500)
    // Compiling is past anything the fake floor reaches this early, and still
    // short of the stretch the finish keeps for itself.
    const atCompile = lift()
    expect(atCompile).toBeGreaterThan(liftAt(0.7))
    expect(atCompile).toBeLessThan(liftAt(FINISH_FROM))
  })
})

describe('SplashScreen finish', () => {
  function startLoad(): void {
    act(() => {
      markSolverStarted()
      markAnchorStarted()
    })
  }

  function finishLoad(): void {
    act(() => {
      markSolverReady()
      markAnchorReady()
    })
  }

  it('waits for the startup assets as well as the kernel', async () => {
    let assetsArrive: () => void = () => {}
    act(() => {
      startBootAssetPreload([() => new Promise<void>(resolve => { assetsArrive = resolve })])
    })
    render(<SplashScreen />)
    startLoad()
    finishLoad()
    advance(SPLASH_FINISH_MS + SPLASH_FULL_LINGER_MS + 100)
    // The kernel is ready, the env map and icons are not: still up.
    expect(screen.getByTestId('splash-screen')).toBeInTheDocument()

    await act(async () => {
      assetsArrive()
      await vi.advanceTimersByTimeAsync(0)
    })
    advance(SPLASH_FINISH_MS + SPLASH_FULL_LINGER_MS + 20)
    expect(screen.queryByTestId('splash-screen')).toBeNull()
  })

  it('shows nothing when the kernel is ready without a load', () => {
    render(<SplashScreen />)
    expect(screen.queryByTestId('splash-screen')).toBeNull()
  })

  it('spends the finish on the last stretch, shows full, then leaves', () => {
    render(<SplashScreen />)
    startLoad()
    expect(screen.getByTestId('splash-screen')).toBeInTheDocument()
    advance(200)
    const atReady = lift()
    expect(atReady).toBeLessThan(liftAt(FINISH_FROM))

    finishLoad()
    // The fill is still on its way most of the finish: a timed move, not a snap.
    advance(SPLASH_FINISH_MS / 2)
    const midway = lift()
    expect(midway).toBeGreaterThan(atReady)
    expect(midway).toBeLessThan(WAVE_LIFT_FULL)

    advance(SPLASH_FINISH_MS / 2 + 20)
    expect(lift()).toBe(WAVE_LIFT_FULL)
    expect(screen.getByTestId('splash-screen')).toBeInTheDocument()

    advance(SPLASH_FULL_LINGER_MS)
    expect(screen.queryByTestId('splash-screen')).toBeNull()
  })
})
