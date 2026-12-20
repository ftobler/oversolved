import { Spinner } from '@/components/shared/Spinner'
import '@/components/shared/LoadingState.css'

interface LoadingStateProps {
  label?: string
}

// The in-column wait indicator: a spinner and the verb being waited on. A
// column or dialog whose pending fetch would otherwise paint an empty or
// finished state renders this instead, so a long wait is visible and never
// reads as "nothing here" or "done". Opening an editor or resolving a route's
// document kind is the exception: that wait is the bare dark page, no spinner
// or text, because the flash is shorter than the thing it would announce.
export function LoadingState({ label = 'Loading...' }: LoadingStateProps) {
  return (
    <div className="loading-state" role="status" aria-live="polite">
      <span className="loading-state-spinner">
        <Spinner className="loading-state-svg" circleClassName="loading-state-path" />
      </span>
      <span className="loading-state-label">{label}</span>
    </div>
  )
}
