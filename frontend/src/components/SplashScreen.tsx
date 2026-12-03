import { useSyncExternalStore } from 'react'
import {
  getOccLoadProgress,
  occLoadFraction,
  subscribeOccLoadProgress,
} from '@/kernel/occ/loadProgress'
import { useKernelReady } from '@/hooks/useKernelReady'
import { getBootAssetsReady, subscribeBootAssets } from '@/stores/bootAssets'
import { BrandLoadingMark } from '@/components/brand/BrandMark'
import { useSplashGauge, useSplashVisible } from '@/components/brand/useSplashGauge'
import './SplashScreen.css'

// Flip to true to keep the splash mounted regardless of kernel readiness, so
// the splash can be styled and iterated on without waiting for (or mocking)
// the kernel load. Leave false in shipped builds.
export const SPLASH_DEBUG_HOLD = false

interface SplashScreenProps {
  debugHold?: boolean
}

// The splash is the loading mark and one line naming the stage. The mark is
// the gauge: its wave height is the load's progress (with a fake floor, see
// splashGauge.ts). It is drawn, not typeset, so nothing on it waits for a font.
export default function SplashScreen({ debugHold = SPLASH_DEBUG_HOLD }: SplashScreenProps) {
  // Both read unconditionally: a short-circuit would skip a hook.
  const kernelReady = useKernelReady()
  const assetsReady = useSyncExternalStore(subscribeBootAssets, getBootAssetsReady, getBootAssetsReady)
  const ready = kernelReady && assetsReady
  const visible = useSplashVisible(ready)
  const held = debugHold || SPLASH_DEBUG_HOLD
  if (!visible && !held) return null
  // A held splash never completes, so it can be styled mid-load.
  return <SplashContent done={ready && !held} />
}

// Mounted only while the splash is up, so the gauge's clock starts with it.
function SplashContent({ done }: { done: boolean }) {
  const occLoad = useSyncExternalStore(subscribeOccLoadProgress, getOccLoadProgress)
  const fill = useSplashGauge(occLoadFraction(occLoad), done)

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
        <BrandLoadingMark className="splash-screen-loader" progress={fill} />
        <p className="splash-screen-status">{kernelStatus}</p>
      </div>
    </div>
  )
}
