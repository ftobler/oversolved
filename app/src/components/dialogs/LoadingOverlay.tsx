import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useSolverStore } from '@/stores/solverStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { Spinner } from '@/components/shared/Spinner'
import { getOccLoadProgress, occLoadPercent, subscribeOccLoadProgress } from '@/kernel/occ/loadProgress'
import { getSolveProgress, subscribeSolveProgress, type RunningFeature } from '@/kernel/worker/solveProgress'
import { featureDisplayName } from '@/utils/core/displayNames'
import '@/components/dialogs/LoadingOverlay.css'

interface LoadingOverlayProps {
  isDocumentLoading?: boolean
}

const CANCEL_DELAY_MS = 5000
// A feature name only appears once the solve has been inside it this long: the
// ordinary 60 ms projection must not flash a label on every keystroke.
const FEATURE_DELAY_MS = 1000

export default function LoadingOverlay({ isDocumentLoading = false }: LoadingOverlayProps) {
  const isSolving = useSolverStore(s => s.isSolving)
  const onCancelSolve = useSolverStore(s => s.onCancelSolve)
  const isVisible = isDocumentLoading || isSolving
  const occLoad = useSyncExternalStore(subscribeOccLoadProgress, getOccLoadProgress)
  const solveProgress = useSyncExternalStore(subscribeSolveProgress, getSolveProgress)
  const features = usePartEditorStore(s => s.features)
  const [showCancel, setShowCancel] = useState(false)
  const [revealed, setRevealed] = useState<RunningFeature | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (isSolving && onCancelSolve) {
      timerRef.current = setTimeout(() => setShowCancel(true), CANCEL_DELAY_MS)
    }
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
      setShowCancel(false)
    }
  }, [isSolving, onCancelSolve])

  // The running feature's name waits out the delay from ITS mark, not from the
  // mount: a mark that arrived before this rendered still gets the full second,
  // and a new mark restarts the wait. The revealed value names the mark it was
  // revealed for, so a clear or a newer mark hides it without a reset render.
  const running = solveProgress.running
  useEffect(() => {
    if (running === null || !isVisible) return
    if (revealed?.featureId === running.featureId && revealed.startedAt === running.startedAt) return
    const elapsed = Date.now() - running.startedAt
    const timer = setTimeout(() => setRevealed(running), Math.max(0, FEATURE_DELAY_MS - elapsed))
    return () => clearTimeout(timer)
  }, [running, isVisible, revealed])

  const handleCancel = () => {
    onCancelSolve?.()
  }

  // The kernel load is the long pole of the first solve; a plain spinner says
  // nothing while ~10 MB compressed crosses the wire.
  const kernelStatus =
    occLoad.phase === 'downloading'
      ? occLoadPercent(occLoad) === null
        ? 'Loading geometry kernel'
        : `Loading geometry kernel ${occLoadPercent(occLoad)}%`
      : occLoad.phase === 'compiling'
        ? 'Compiling geometry kernel'
        : null

  // A solve stuck inside one feature says which one, in the user's name for it
  // (never an id). The queue clause appears only when the user's own edit is the
  // request waiting behind it.
  const revealedNow = running !== null && revealed?.featureId === running.featureId &&
    revealed.startedAt === running.startedAt
  const featureName = running === null ? null : featureDisplayName({ id: running.featureId }, features)
  const featureStatus =
    isVisible && revealedNow && featureName !== null
      ? `Rebuilding ${featureName}…${solveProgress.queued ? ' your edit runs next' : ''}`
      : null
  const status = kernelStatus ?? featureStatus

  return (
    <div className={`loading-overlay${isVisible ? ' visible' : ''}`}>
      <div className="loading-overlay-content">
        <div className="md3-spinner-container">
          <div className="md3-spinner-rotator">
            <Spinner className="md3-spinner-svg" circleClassName="md3-spinner-path" />
          </div>
        </div>
        {isVisible && status !== null && (
          <p className="loading-message">{status}</p>
        )}
        {showCancel && (
          <button className="loading-cancel-btn" onClick={handleCancel} type="button">
            Cancel
          </button>
        )}
      </div>
    </div>
  )
}
