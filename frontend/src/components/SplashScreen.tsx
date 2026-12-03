import { useSyncExternalStore } from 'react'
import {
  getOccLoadProgress,
  occLoadFraction,
  subscribeOccLoadProgress,
} from '@/kernel/occ/loadProgress'
import { useKernelReady } from '@/hooks/useKernelReady'
import { BrandLoadingMark } from '@/components/brand/BrandMark'
import './SplashScreen.css'

// Flip to true to keep the splash mounted regardless of kernel readiness, so
// the splash can be styled and iterated on without waiting for (or mocking)
// the kernel load. Leave false in shipped builds.
export const SPLASH_DEBUG_HOLD = false

interface SplashScreenProps {
  debugHold?: boolean
}

// The splash is the loading mark and one line naming the stage. The mark is
// the gauge: its wave height is the load's progress. It is drawn, not
// typeset, so nothing on it waits for a font.
export default function SplashScreen({ debugHold = SPLASH_DEBUG_HOLD }: SplashScreenProps) {
  const ready = useKernelReady()
  const held = debugHold || SPLASH_DEBUG_HOLD
  const occLoad = useSyncExternalStore(subscribeOccLoadProgress, getOccLoadProgress)

  if (ready && !held) return null

  // The label names the stage, never a percentage: the wave already shows how
  // far the load is.
  const kernelStatus =
    occLoad.phase === 'downloading'
      ? 'Loading geometry kernel'
      : occLoad.phase === 'compiling'
        ? 'Compiling geometry kernel'
        : 'Loading solvers...'

  return (
    <div className="splash-screen" data-testid="splash-screen" role="status">
      <div className="splash-screen-content">
        <BrandLoadingMark className="splash-screen-loader" progress={occLoadFraction(occLoad)} />
        <p className="splash-screen-status">{kernelStatus}</p>
      </div>
    </div>
  )
}
