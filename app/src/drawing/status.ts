// The drawing status vocabulary, mapped from the engine's derive statuses plus
// the facts only the host knows (a failed job, a missing source, a projection
// note). Levels follow the shared vocabulary: pending is grey and is never a
// failure (R5), a note is informational, an approximation is a warning, and an
// error is red. Names are labels, never ids.

import type { DrawingEngineStatus } from './engine'

export type DrawingStatusLevel = 'pending' | 'note' | 'warning' | 'error'

export interface DrawingViewStatus {
  view: string
  level: DrawingStatusLevel
  message: string
}

export interface DrawingNote {
  code: string
  message: string
}

export interface DrawingStatusInput {
  engine: readonly DrawingEngineStatus[]
  // View id -> the host's failure sentence.
  errors: ReadonlyMap<string, string>
  // View id -> the source's last known display name; empty when the drawing
  // never saw the entry (only the stored id is left).
  missing: ReadonlyMap<string, string>
  // View id -> the projection note the job returned.
  notes: ReadonlyMap<string, DrawingNote>
  labelOf: (view: string) => string
}

/** One neutral sentence for a source the workspace no longer holds, shared by
 *  the edit card's status panel, the tree tooltip and the headless reply. An
 *  empty name is a source the drawing never saw a display name for. */
export function missingSourceMessage(name: string): string {
  return name === '' ? 'the source is missing' : `the source '${name}' is missing`
}

function missingMessage(view: string, name: string, labelOf: (view: string) => string): string {
  return `${labelOf(view)}: ${missingSourceMessage(name)}`
}

function levelOfNote(code: string): DrawingStatusLevel {
  return code === 'hidden-approximated' || code === 'seam-silhouette' || code === 'lines-dropped' || code === 'assembly-unsolved'
    ? 'warning'
    : 'note'
}

/** One row per view that is not simply `ok`, in engine document order. A host
 *  failure or a missing source outranks the engine's pending row for the same
 *  view, because it is the reason the projection will never arrive. */
export function drawingStatuses(input: DrawingStatusInput): DrawingViewStatus[] {
  const rows: DrawingViewStatus[] = []
  const seen = new Set<string>()
  for (const row of input.engine) {
    seen.add(row.id)
    const view = row.id
    // A dimension row's message already names the dimension and its view, so
    // it is shown verbatim rather than prefixed a second time.
    if (row.kind === 'dimension') {
      if (row.status === 'error' || row.status === 'pending') {
        rows.push({
          view,
          level: row.status === 'error' ? 'error' : 'pending',
          message: row.message ?? `${input.labelOf(view)} cannot be measured`,
        })
      }
      continue
    }
    const error = input.errors.get(view)
    if (error !== undefined) {
      rows.push({ view, level: 'error', message: `${input.labelOf(view)}: ${error}` })
      continue
    }
    const missing = input.missing.get(view)
    if (missing !== undefined) {
      rows.push({ view, level: 'error', message: missingMessage(view, missing, input.labelOf) })
      continue
    }
    if (row.status === 'pending') {
      rows.push({
        view,
        level: 'pending',
        message: `${input.labelOf(view)}: ${row.message ?? 'projection pending'}`,
      })
      continue
    }
    if (row.status === 'ok') {
      const note = input.notes.get(view)
      if (note !== undefined) {
        rows.push({
          view,
          level: levelOfNote(note.code),
          message: `${input.labelOf(view)}: ${note.message}${row.message !== undefined && row.message !== '' ? `; ${row.message}` : ''}`,
        })
        continue
      }
      // The engine sets a message on an ok row when its own render dropped
      // visible lines (a style or pick drop); that is a warning, not silence.
      if (row.message !== undefined && row.message !== '') {
        rows.push({
          view,
          level: 'warning',
          message: `${input.labelOf(view)}: ${row.message}`,
        })
      }
    }
  }
  // A host error or note can name a view the engine did not list (a source that
  // vanished leaves no placement)? Every visible view is a placement, so this
  // is only a guard against a race: report it rather than drop it silently.
  for (const [view, message] of input.errors) {
    if (!seen.has(view)) rows.push({ view, level: 'error', message: `${input.labelOf(view)}: ${message}` })
  }
  for (const [view, missing] of input.missing) {
    if (!seen.has(view)) {
      rows.push({ view, level: 'error', message: missingMessage(view, missing, input.labelOf) })
    }
  }
  return rows
}

export function statusOfView(rows: readonly DrawingViewStatus[], view: string): DrawingViewStatus | undefined {
  return rows.find(row => row.view === view)
}

/** The shared mark shape for an error/warning row; pending and note have no
 *  mark (a pending view is grey, not a failure). */
export function statusMark(row: DrawingViewStatus | undefined): { level: 'warning' | 'error' | null; message: string } {
  if (!row) return { level: null, message: '' }
  if (row.level === 'error') return { level: 'error', message: row.message }
  if (row.level === 'warning') return { level: 'warning', message: row.message }
  return { level: null, message: '' }
}
