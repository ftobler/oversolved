import type { StatusMark } from '@/utils/core/statusMark'

/**
 * A status mark as a line of text: inside the status card under the open
 * editor for the item's last solve, or beside a section message. One component
 * for both, so a failed build and an inline section message read alike.
 * `role="status"` is announced without stealing focus from the viewport the
 * user keeps picking in. Pick refusals are transient toasts and typed value
 * refusals are border-only, so neither renders a field mark through this.
 *
 * Clicks stop here: the line renders beside editable controls, and clicking
 * the mark must not be read as clicking the control it sits under. The item
 * line moved into its own floating card with the rest of the editor, so one
 * component keeps the guard for both.
 *
 * The brief `summary` is what the card shows when a mark has one (a sketch
 * solve joins every warning sentence into `message`); the full `message` stays
 * on the name's hover and in every machine-facing reply. */
export function StatusMessage({ mark }: { mark: Pick<StatusMark, 'level' | 'message' | 'summary'> }) {
  if (mark.level === null) return null
  return (
    <div
      className={`status-message status-message--${mark.level}`}
      role="status"
      onClick={(e) => e.stopPropagation()}
    >
      {mark.summary ?? mark.message}
    </div>
  )
}
