/**
 * The one place "did this feature fail?" is decided.
 *
 * The kernel already answers this uniformly: every leaf that throws is caught in
 * one spot (`kernel/builder.ts`, `result[fid] = {status: 'exception', exception}`),
 * so the failure signal never depends on the feature's KIND. The tree re-derived
 * it behind a hardcoded list of kinds instead, and a kind missing from that list
 * -- `delete_body`, `import_step`, `mirror`, `sketch`, `plane` -- could fail with
 * an exception and still render as a healthy feature. That is why this takes no
 * kind argument: reading the result for every kind is the whole point.
 *
 * `status !== 'ok'` is NOT the rule, and that is what the kind list was papering
 * over. The sketch's own state words and suppression are not failures:
 *   - a sketch's `status` is its CONSTRAINT state (`fully_constrained` /
 *     `underconstrained` / `overconstrained`, kernel/features/sketch.ts), never
 *     `'ok'` -- the naive test reddens every sketch in the document;
 *   - `'needs_plane'` is an incomplete edit: the sketch has no plane pick yet,
 *     so it was skipped before the solver and draws nothing;
 *   - `'needs_pick'` is the same incomplete state for any feature whose
 *     required pick still holds nothing (a fresh boolean, mirror source,
 *     pattern axis, revolve axis);
 *   - `'suppressed'` (kernel/builder.ts) is the user switching a feature off,
 *     which used to render as red AND struck through at the same time.
 * The satisfiable sketch words and the incomplete states are excluded by name,
 * the words imported from the codec/shared status module so the copies cannot
 * drift. An underconstrained sketch still gets a mark -- yellow, through the
 * kernel's `solver_warning` -- because free geometry is a build warning; it is
 * not a failure, and it never fails an export. `needs_plane` and `needs_pick`
 * are the same yellow warning in the tree, though the export boundary still
 * blocks them because no geometry was built. `overconstrained` is a genuinely
 * failed solve (the geometry is a compromise), so it falls to the error branch.
 * Anything else unrecognised counts as a failure, so a status word invented
 * later shows up rather than disappearing -- `'error'` (extrude/revolve "no
 * closed profile") is already such a word.
 */
import { isFeaturePartsResult } from '@/types/cad'
import { STATUS_NAME, Status } from '@/wasm-kernel/codec'
import { degenerateEntityWarning, type DegenerateEntity } from '@/utils/entitySizeProblems'
import {
  NEEDS_PICK_STATUS,
  NEEDS_PICK_WARNING,
  SKETCH_NEEDS_PLANE_STATUS,
  SKETCH_NEEDS_PLANE_WARNING,
  underconstrainedHead,
} from './sketchStatus'
import { NO_MARK, type StatusMark } from './statusMark'

/** Statuses that report a satisfiable state rather than a pass/fail. */
const NON_FAILURE_STATUSES: ReadonlySet<string> = new Set<string>([
  STATUS_NAME[Status.fully_constrained],
  STATUS_NAME[Status.underconstrained],
  SKETCH_NEEDS_PLANE_STATUS,
  NEEDS_PICK_STATUS,
  'suppressed',
])

// Shown when the kernel marked a feature but gave no words: a mark the user
// can see must always say something, in the tree tooltip and in the editor.
const DEFAULT_ERROR = 'The feature failed to build.'
const DEFAULT_WARNING = 'Only part of the feature was applied.'
// The drive's `defaultMessage` uses the same words for an overconstrained
// sketch, and the plan's law is that both boundaries say one thing.
const DEFAULT_OVERRICONSTRAINED = 'the sketch is overconstrained'

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)

/** The structured degenerate list a sketch solve reports, or [] for any other
 *  result. Read once so the summary count and the overconstrained replacement
 *  cannot disagree about which entries count. */
function degenerateEntitiesOf(result: object): DegenerateEntity[] {
  const raw = (result as { degenerate_entities?: unknown }).degenerate_entities
  return Array.isArray(raw)
    ? raw.filter((entry): entry is DegenerateEntity =>
        typeof entry === 'object' && entry !== null
        && typeof (entry as { id?: unknown }).id === 'string'
        && typeof (entry as { reason?: unknown }).reason === 'string')
    : []
}

/** The brief count line for degenerate solved curves: the category and the
 *  number, never the ids, coordinates or tolerance prose the full warning
 *  carries (those stay on the name's hover and in the MCP reply). */
function degenerateCountSummary(count: number): string {
  return count === 1
    ? '1 entity is degenerate and is left out of profiles'
    : `${count} entities are degenerate and are left out of profiles`
}

/**
 * The one line the status card shows for a sketch solve, or undefined for a
 * mark that is already brief (every non-sketch mark, and a sketch whose only
 * note is one short sentence). `message` keeps the full joined text for the
 * name hover, MCP and the regression baseline.
 *
 * An underconstrained sketch always reads as its DOF head: the stored warning
 * may carry the free-entity tail, dropped-constraint sentences and degenerate
 * prose on top, and the 2026-12-12 report is that paragraph in a card. The
 * at-extreme sentence (which replaces the head in the stored string) is
 * likewise brief on the card; the hover keeps its specific cause. A degenerate
 * curve on any other sketch status (an overconstrained solve, or a fully
 * constrained one with an ignored constraint) gets the count only.
 */
function sketchSummary(
  status: unknown,
  dof: unknown,
  degenerate: readonly DegenerateEntity[],
): string | undefined {
  if (status === STATUS_NAME[Status.underconstrained] && typeof dof === 'number') {
    return underconstrainedHead(dof)
  }
  if (degenerate.length > 0) return degenerateCountSummary(degenerate.length)
  return undefined
}

/**
 * The feature's item mark from the last solve: whether it failed, how badly,
 * and why. The tree row and the open editor both read this one answer.
 *
 * `bodies` is consulted because a feature can solve fine and still produce
 * geometry that will not tessellate. Any ONE of its bodies failing has to
 * redden the row: a feature owns every body it made
 * (kernel/features/partSplit.ts), so reading only `body_id` left a split sibling
 * rendering nothing behind a healthy-looking feature.
 *
 * The severity split is intentional: a `partial` result (fillet/chamfer, hole,
 * extrude/revolve/sweep profile fan-out) built a valid solid from the picks that
 * resolved -- downstream stays solvable, so it is a warning, not the hard-error
 * red of an `exception`. A `solver_warning` on an otherwise 'ok' result is the
 * same kind of warning: the kernel could not honour the authored intent (an
 * up_to with no usable stop built nothing) or the operation changed nothing,
 * and that note is the only trace of it. A `solver_note` is deliberately not read:
 * it reports geometry the solve did build (a blend's tangent chain), so it is
 * informational and gets no mark.
 */
export function featureFailure(
  featureId: string,
  solveResults: Record<string, unknown> | undefined | null,
  parts: Record<string, { mesh_error?: string }> | undefined | null,
): StatusMark {
  const result = solveResults?.[featureId]
  if (typeof result !== 'object' || result === null) return NO_MARK

  const partResult = isFeaturePartsResult(result) ? result : undefined
  const partIds = partResult
    ? (partResult.body_ids ?? (partResult.body_id ? [partResult.body_id] : []))
    : []
  const meshError = partIds.map(bid => parts?.[bid]?.mesh_error).find(m => !!m)

  const status = (result as { status?: unknown }).status
  const statusFailed = typeof status === 'string'
    && status !== 'ok'
    && !NON_FAILURE_STATUSES.has(status)

  const r = result as { exception?: unknown; solver_warning?: unknown; sheet_note?: unknown; mesh_warning?: unknown }
  const exception = str(r.exception)
  const solverWarning = str(r.solver_warning)
  // The brief card line's inputs: the sketch's DOF and its structured
  // degenerate list. Both are read here once, so the warning branch and the
  // overconstrained replacement count the same entries.
  const dof = (result as { dof?: unknown }).dof
  const degenerate = degenerateEntitiesOf(result)
  // The sheet transaction's recognition notes (a countersink or post-form hole
  // workaround, an unnamed panel). The build is valid, so this is a yellow mark,
  // not an error; the drive reply still reads the same text from `solver_note`.
  const sheetNote = str(r.sheet_note)

  if (!statusFailed && !meshError) {
    if (sheetNote) {
      const text = solverWarning === undefined ? sheetNote : `${sheetNote}; ${solverWarning}`
      return { failed: false, level: 'warning', message: text }
    }
    // A good solve is unmarked unless the kernel noted a fallback on it. An
    // underconstrained sketch and an incomplete one are warnings that have not
    // failed: one still has freedom, the other waits for its pick.
    if (!solverWarning) {
      if (status === SKETCH_NEEDS_PLANE_STATUS) {
        return { failed: false, level: 'warning', message: SKETCH_NEEDS_PLANE_WARNING }
      }
      if (status === NEEDS_PICK_STATUS) {
        return { failed: false, level: 'warning', message: NEEDS_PICK_WARNING }
      }
      return NO_MARK
    }
    const underconstrained = status === STATUS_NAME[Status.underconstrained]
    const summary = sketchSummary(status, dof, degenerate)
    return {
      failed: !underconstrained && status !== SKETCH_NEEDS_PLANE_STATUS && status !== NEEDS_PICK_STATUS,
      level: 'warning',
      message: solverWarning,
      ...(summary !== undefined && { summary }),
    }
  }

  // Only the kernel's own 'partial' status is a warning; anything else that
  // failed -- including a partial result whose own body will not tessellate
  // (mesh_error) -- is an error.
  if (status === 'partial' && !meshError) {
    const notes = [exception, solverWarning].filter((m): m is string => m !== undefined)
    return { failed: true, level: 'warning', message: notes.length > 0 ? notes.join('; ') : DEFAULT_WARNING }
  }
  // An overconstrained sketch is the verdict the tree used to hide entirely.
  // Its result carries the culprit constraints the solve could not satisfy, so
  // the message names how many are in conflict instead of a generic line. A
  // degenerate entity is a different cause: it must name itself here, because
  // "the sketch is overconstrained" is true but tells the author nothing to fix.
  // Only the structured degenerate list earns that replacement; an ignored
  // constraint or an unresolved projection can ride beside a real conflict and
  // must keep the culprit count.
  if (status === 'overconstrained') {
    if (degenerate.length > 0) {
      const summary = sketchSummary(status, dof, degenerate)
      return {
        failed: true,
        level: 'error',
        message: degenerate.map(entry => degenerateEntityWarning(entry.id, entry.reason)).join(' '),
        ...(summary !== undefined && { summary }),
      }
    }
    const constraints = (result as { constraints?: Record<string, { culprit?: unknown }> }).constraints
    const culprits = constraints === undefined
      ? 0
      : Object.values(constraints).filter(c => c?.culprit === true).length
    const which = culprits > 0
      ? ` (${culprits} conflicting constraint${culprits === 1 ? '' : 's'})`
      : ''
    return { failed: true, level: 'error', message: `${DEFAULT_OVERRICONSTRAINED}${which}` }
  }
  return {
    failed: true,
    level: 'error',
    message: exception ?? meshError ?? str(r.mesh_warning) ?? DEFAULT_ERROR,
  }
}
