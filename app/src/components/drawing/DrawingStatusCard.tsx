import type { DrawingViewStatus } from '@/drawing/status'

const LEVEL_ICON: Record<DrawingViewStatus['level'], string> = {
  pending: 'hourglass_empty',
  note: 'info',
  warning: 'warning',
  error: 'error',
}

/**
 * The drawing's status card: one row per view that is not healthy. Pending is
 * grey and explicitly not a failure (R5); a warning is an approximation or a
 * lost silhouette; an error names the view and the source. The card is the only
 * place these sentences surface, so a red canvas colour always has a reason
 * beside it.
 */
export function DrawingStatusCard({ rows }: { rows: readonly DrawingViewStatus[] }) {
  if (rows.length === 0) return null
  return (
    <div className="glass-panel drawing-status-panel" role="status" aria-label="Drawing status">
      {rows.map(row => (
        <div key={row.view} className={`drawing-status-row drawing-status-${row.level}`}>
          <span className="material-icons drawing-status-icon" aria-hidden="true">{LEVEL_ICON[row.level]}</span>
          <span className="drawing-status-message">{row.message}</span>
        </div>
      ))}
    </div>
  )
}
