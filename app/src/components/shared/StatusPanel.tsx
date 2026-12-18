import type { ReactNode } from 'react'
import type { StatusMark } from '@/utils/core/statusMark'
import { StatusMessage } from '@/components/shared/StatusMessage'
import { Icon } from '@/components/shared/Icon'
import '@/components/layout/Glass.css'
import '@/components/shared/StatusPanel.css'
import errorIcon from '@/assets/icons/status-error.svg'
import warningIcon from '@/assets/icons/status-warning.svg'

const LEVEL_ICONS = {
  error: errorIcon,
  warning: warningIcon,
} as const

/**
 * An item's solve mark as its own glass card after the open editor in the right
 * column's flow (components/layout/FeatureEditPanel.tsx, AssemblyEditPanel.tsx).
 * The editor card frames only the form; the mark follows it, so it pushes the
 * cards below down rather than covering them and it scrolls with the column
 * instead of being clipped. The editor's own markup is the same with or without
 * a mark. It docks just under the editor card and wears its level's tint, while
 * the icon and every line of the message share the level's colour.
 *
 * The icon is decorative (hidden from assistive tech): the message carries the meaning and the
 * card's role comes from the StatusMessage inside it. Field refusals keep their
 * plain line under the offending control and never reach this card.
 *
 * `summary` is a data section beside the mark (the tracked sheet's model). It
 * can stand alone on a healthy solve, so the card renders whenever either part
 * has something to say.
 */
export function StatusPanel({
  mark, summary,
}: {
  mark: Pick<StatusMark, 'level' | 'message' | 'summary'>
  summary?: ReactNode
}) {
  const hasMark = mark.level !== null
  if (!hasMark && summary === undefined) return null
  return (
    <div className={`glass-panel feature-status-panel${hasMark ? ` feature-status-panel--${mark.level}` : ''}`}>
      {mark.level !== null && (
        <Icon
          className={`feature-status-icon feature-status-icon--${mark.level}`}
          src={LEVEL_ICONS[mark.level]}
        />
      )}
      <div className="feature-status-content">
        {hasMark && <StatusMessage mark={mark} />}
        {summary}
      </div>
    </div>
  )
}
