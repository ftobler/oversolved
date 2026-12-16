/**
 * The one shape every editor status is reported in.
 *
 * There are two levels a user can observe, and both carry this mark:
 *   - a FIELD mark: input the field refused before anything reached the
 *     document (a pick its rule rejects, a value that does not evaluate or
 *     breaks the field's rule). Always an error: the input did not take.
 *   - an ITEM mark: what the last solve said about a feature, mate or part.
 *     'error' when nothing usable was built, 'warning' when the result is
 *     valid but not everything asked for happened (partial picks, a fallback,
 *     an operation that changed nothing).
 * Every surface renders a mark the same way: the tree row badges its icon by
 * level (components/layout/RowIcon.tsx) and shows the message on the name's
 * hover, and the open editor shows the brief summary (or the message when
 * there is none) in its own status card under the panel
 * (components/shared/StatusPanel.tsx). No consumer invents its own severity or
 * wording.
 */
export type StatusLevel = 'error' | 'warning'

export interface StatusMark {
  // True when the result is not what was asked for. Distinct from `level`:
  // an underconstrained assembly is a warning that has not failed.
  failed: boolean
  // What the user sees: null for no mark at all.
  level: StatusLevel | null
  // Human-readable cause, '' only when there is no mark. This is the full text:
  // the name's hover, the MCP reply and the regression baseline read it.
  message: string
  // The one brief line the status card shows instead of `message` when the
  // full cause is too long to read in a card (a sketch solve joins every
  // warning sentence). Absent means the card shows `message`; the hover always
  // keeps the full text.
  summary?: string
}

export const NO_MARK: StatusMark = { failed: false, level: null, message: '' }

/** A pick refusal: the field rule supplies the reason, so the message cannot
 *  misstate what the field takes. Typed value refusals are border-only; their
 *  full sentence comes from `refusalText` for the hover and accessible text. */
export function fieldRefusal(kind: 'Pick', reason: string | null): StatusMark {
  return reason === null ? NO_MARK : { failed: true, level: 'error', message: `${kind} refused: ${reason}` }
}

/** A field refusal as its full sentence: the hover title and accessible
 *  description of a red value field, and the text the viewport value dialogs'
 *  `validate` returns (null accepts). */
export function refusalText(kind: 'Pick' | 'Value', reason: string | null): string | null {
  return reason === null ? null : `${kind} refused: ${reason}`
}
