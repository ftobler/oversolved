// The drawing status vocabulary, mapped from the engine's derive statuses plus
// the facts only the host knows (a failed job, a missing source, a projection
// note). Levels follow the shared vocabulary: pending is grey and is never a
// failure (R5), a note is informational, an approximation is a warning, and an
// error is red. Names are labels, never ids.

import type { DrawingDoc } from '@/types/generated/drawing'
import type { ProjectionNote } from '@/kernel/drawing/types'
import type { DrawingEngineStatus } from './engine'
import {
  bareRef,
  centreMarkView,
  centreMarksOf,
  dimensionView,
  dimensionsOf,
  featureLabel,
  localCutsOf,
  notesOf,
  textItemOnSheet,
  textItemTarget,
} from './viewModel'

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

const WARNING_NOTES: ReadonlySet<string> = new Set<ProjectionNote['code']>([
  'hidden-approximated', 'seam-silhouette', 'lines-dropped', 'assembly-unsolved', 'body-not-cut',
])

/** How serious a projection note is, for the editor and the headless reply. */
export function levelOfNote(code: string): 'warning' | 'note' {
  return WARNING_NOTES.has(code) ? 'warning' : 'note'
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
    if (row.kind === 'note') {
      if (row.status === 'error' || row.status === 'pending') {
        rows.push({
          view,
          level: row.status === 'error' ? 'error' : 'pending',
          message: row.message ?? (row.status === 'error' ? 'Leader target lost' : 'Leader target pending'),
        })
      }
      continue
    }
    if (row.kind === 'centre_mark') {
      if (row.status === 'error' || row.status === 'pending') {
        rows.push({
          view,
          level: row.status === 'error' ? 'error' : 'pending',
          message: row.message ?? (row.status === 'error' ? 'Centre mark target lost' : 'Centre mark target pending'),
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
    // A section whose cut line, or a local cut whose depth, lost its target; the
    // picture it shows is its last.
    if (row.status === 'error') {
      rows.push({
        view,
        level: 'error',
        message: `${input.labelOf(view)}: ${row.message ?? 'cannot be drawn'}`,
      })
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

/** One annotation's identity for the view-row roll-up. */
export interface AnnotationStatusRef {
  id: string
  view: string
  label: string
}

export type DimensionStatusRef = AnnotationStatusRef

/** The document's dimensions tagged with the view they annotate and the label
 *  the roll-up uses to name them. */
export function dimensionStatusRefs(doc: DrawingDoc): AnnotationStatusRef[] {
  return dimensionsOf(doc).map(dimension => ({
    id: dimension.id,
    view: dimensionView(dimension),
    label: featureLabel(doc, dimension),
  }))
}

/** The centre marks tagged with the view they annotate. */
export function centreMarkStatusRefs(doc: DrawingDoc): AnnotationStatusRef[] {
  return centreMarksOf(doc).map(mark => ({
    id: mark.id,
    view: centreMarkView(mark),
    label: featureLabel(doc, mark),
  }))
}

/** The view notes pointing at an element, which alone can lose their target. */
export function noteStatusRefs(doc: DrawingDoc): AnnotationStatusRef[] {
  return notesOf(doc)
    .filter(note => note.note.leader.anchor !== undefined && !textItemOnSheet(note))
    .map(note => ({
      id: note.id,
      view: bareRef(textItemTarget(note)),
      label: featureLabel(doc, note),
    }))
}

/** The local cuts tagged with the view they cut. */
export function localCutStatusRefs(doc: DrawingDoc): AnnotationStatusRef[] {
  return localCutsOf(doc).map(cut => ({
    id: cut.id,
    view: bareRef(cut.local_cut.view),
    label: featureLabel(doc, cut),
  }))
}

/** Everything that rolls up into its view row: dimensions, centre marks,
 *  anchored notes and local cuts. */
export function annotationStatusRefs(doc: DrawingDoc): AnnotationStatusRef[] {
  return [
    ...dimensionStatusRefs(doc),
    ...centreMarkStatusRefs(doc),
    ...noteStatusRefs(doc),
    ...localCutStatusRefs(doc),
  ]
}

const LEVEL_RANK: Record<DrawingStatusLevel, number> = {
  note: 0,
  pending: 1,
  warning: 2,
  error: 3,
}

// The engine's dimension message already names the dimension ("Dimension 1 in
// Front lost its reference"); only a message that does not is prefixed.
function dimensionMessage(label: string, message: string): string {
  if (message === '') return label
  return message.startsWith(label) ? message : `${label}: ${message}`
}

/**
 * The row a view shows in the tree and edit card: its own status unless one of
 * its annotations (dimension, centre mark or leader note) is worse (error over
 * warning over pending over note). The view's own row wins a tie so a missing
 * source is not hidden behind the annotations that depend on it, and the first
 * annotation in document order wins a tie between annotations. Pending and note
 * rows still map to no mark through `statusMark`, matching the view status rule.
 */
export function rollUpViewStatus(
  rows: readonly DrawingViewStatus[],
  view: string,
  annotations: readonly AnnotationStatusRef[],
): DrawingViewStatus | undefined {
  const own = statusOfView(rows, view)
  let best = own
  let bestRank = own === undefined ? -1 : LEVEL_RANK[own.level]
  for (const annotation of annotations) {
    if (annotation.view !== view) continue
    const status = statusOfView(rows, annotation.id)
    if (status === undefined) continue
    const rank = LEVEL_RANK[status.level]
    if (rank <= bestRank) continue
    best = {
      view,
      level: status.level,
      message: dimensionMessage(annotation.label, status.message),
    }
    bestRank = rank
  }
  return best
}

/** The shared mark shape for an error/warning row; pending and note have no
 *  mark (a pending view is grey, not a failure). */
export function statusMark(row: DrawingViewStatus | undefined): { level: 'warning' | 'error' | null; message: string } {
  if (!row) return { level: null, message: '' }
  if (row.level === 'error') return { level: 'error', message: row.message }
  if (row.level === 'warning') return { level: 'warning', message: row.message }
  return { level: null, message: '' }
}
