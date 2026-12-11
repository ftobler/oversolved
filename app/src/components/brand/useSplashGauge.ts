import { useEffect, useRef, useState } from 'react'
import {
  easeToward,
  finishFill,
  loadingTarget,
  SPLASH_FINISH_MS,
  SPLASH_FULL_LINGER_MS,
} from '@/components/brand/splashGauge'

/**
 * The fill the splash shows, advanced once per animation frame from the mount
 * on. While loading it eases toward the real fraction or the fake floor,
 * whichever is further (both below FINISH_FROM); from `done` on it runs the
 * timed finish up to full. The loop stops when the fill is full.
 */
export function useSplashGauge(real: number, done: boolean): number {
  const [shown, setShown] = useState(0)
  // The frame loop reads the latest inputs without restarting, so the fake
  // floor's clock runs from the mount, not from the last progress report.
  const input = useRef({ real, done })
  useEffect(() => {
    input.current = { real, done }
  }, [real, done])

  useEffect(() => {
    let frame = 0
    let start: number | null = null
    let last = 0
    let value = 0
    // The fill and the time at the frame `done` was first seen.
    let finish: { from: number; at: number } | null = null
    const tick = (now: number) => {
      if (start === null) {
        start = now
        last = now
      }
      if (input.current.done && finish === null) finish = { from: value, at: now }
      value =
        finish !== null
          ? finishFill(finish.from, now - finish.at)
          : easeToward(value, loadingTarget(input.current.real, now - start), now - last)
      last = now
      setShown(value)
      if (value < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [])

  return shown
}

/**
 * Whether the splash is up. It shows while the kernel is not ready, and once a
 * load it showed completes it stays `holdMs` longer so the gauge can finish.
 * Ready without ever having loaded (before any warm call, or in a test mount)
 * shows nothing at all, as before.
 */
export function useSplashVisible(
  ready: boolean,
  holdMs: number = SPLASH_FINISH_MS + SPLASH_FULL_LINGER_MS,
): boolean {
  const [loaded, setLoaded] = useState(!ready)
  const [finished, setFinished] = useState(false)
  // Adjusting state during render, React's pattern for state derived from a
  // prop change: a load starting re-arms the finish.
  if (!ready && !loaded) setLoaded(true)
  if (!ready && finished) setFinished(false)

  useEffect(() => {
    if (!ready || !loaded || finished) return
    const timer = setTimeout(() => setFinished(true), holdMs)
    return () => clearTimeout(timer)
  }, [ready, loaded, finished, holdMs])

  return !ready || (loaded && !finished)
}
