// The one dimension value editor. A freshly placed dimension and a dimension
// label's double-click open the same dialog: the label, the expression input,
// the kind's value rule and Flip side all come
// from here, so the two entry points cannot drift apart.
import { draftDimension } from '@/kernel/sketchDimensions'
import { laterVariablesAt, nameProblem, variableScopeAt, type SolveResultsByFeature } from '@/kernel/features/variable'
import type { Quantity } from '@/utils/fieldUnit'
import { refusalText } from '@/utils/core/statusMark'
import { expressionRefusal, positive, type ValueRule } from '@/utils/core/valueRules'
import { dimensionValueRule } from '@/utils/core/dimensionValueRules'
import { storedRimCount } from '@/utils/constraintOperands'
import { isConstraintKindName } from '@/wasm-kernel/codec'
import { CONSTRAINT_BY_KIND, DIMENSION_TOOL_ICON } from '@/registry/constraintRegistry'
import { iconUrl } from '@/utils/core/iconUrl'
import { getSketchCallback } from './sketchEditorCallbacks'
import { usePartEditorStore } from './partEditorStore'
import type { DialogState } from './sketchEditorTypes'
import { failLoud } from './stateInvariants'

/**
 * The string a dimension value box shows: at most five decimals, trailing zeros
 * trimmed. Five is as fine as the box can show without scrolling its own
 * default, and the exact stored value stays in the document: an unchanged
 * confirm commits nothing, so opening and accepting never nudges a dimension by
 * the display rounding.
 */
export function formatDimensionInput(value: number): string {
  if (!Number.isFinite(value)) return '0'
  // The Number round-trip trims the trailing zeros toFixed pads with, and folds
  // a magnitude that rounds to zero into a plain `0`.
  return String(Number(value.toFixed(5)))
}

/** The dimension editor's leading glyph: the kind's own icon when the registry
 *  names one (the angular dimension today), the dimension tool's otherwise, so
 *  a linear dimension and the toolbar read as the same tool. */
export function dimensionEditorIcon(kind: string | undefined): string {
  const override = kind === undefined ? undefined : CONSTRAINT_BY_KIND.get(kind)?.dimensionIcon
  return iconUrl(override ?? DIMENSION_TOOL_ICON)
}

export interface DimensionEditorOptions {
  featureId: string
  cid: string
  // The point the label sits at, in client pixels.
  clientPos: [number, number]
  // The number the label shows (an angle's in its authored wedge), or
  // null when the placement had no solved geometry to measure.
  value: number | null
  // The value the row stores when it is an expression, so re-opening shows the
  // text as typed instead of the evaluated number. A placement leaves it out:
  // its first box states the measurement it just inserted.
  storedValue?: number | string
  // The constraint kind: it selects the value rule and the dialog icon.
  kind?: string
  label: string
  quantity: Quantity
  // The dimension's current expression name, if it has one.
  name?: string
  // False for a dimension whose value may be zero (the angle, a radial gap).
  validatePositive?: boolean
  // Directional dimensions only: swaps the side the value pins.
  onFlip?: () => void
  // The gesture the dialog owns: confirm commits the transaction, Escape or
  // Cancel rewinds it. A fresh placement's gesture holds its insert; a label
  // edit's adopts the existing row. Either way the live writes are one entry.
  placement?: {
    onCommit: () => void
    onCancel: () => void
    // Runs before every live write and returns the gesture's transaction id
    // when the host has one. A label or fresh placement edit re-opens its
    // adopting gesture here: the dialog is non-modal, so a drag or click
    // outside it may have banked the gesture, and without a reopen each later
    // keystroke would be its own entry and Cancel would rewind nothing.
    onBeforeWrite?: () => string | null | void
  }
  // A fresh placement only: the sketch-local centre the reducer may scale an
  // otherwise unreferenced sketch about, so the first typed length fits. A
  // label edit leaves it out and is a plain value write.
  rescaleAbout?: [number, number]
  // Runs once on confirm when the live writes scaled the sketch, with the
  // overall factor from the dialog's opening about `centre`: the placement's
  // camera follows the new size in one move.
  onScaled?: (factor: number, centre: [number, number]) => void
  // The reference-dimension toggle. A preset-and-locked switch says the probe
  // found the measurement already implied by the other constraints.
  driven?: boolean
  drivenLockHint?: string
  // False when the change was refused: the switch and the value stay.
  onDrivenChange?: (driven: boolean) => boolean | void
  // Runs after the value branch of confirm, for an edit dialog whose probe
  // requires the row itself to become driven.
  afterConfirm?: () => void
}

/** Why the box's text cannot be row `cid`'s value, or null when it can. The
 *  text is judged in place of the row's own, against the same scope the solve
 *  reads: the names above the sketch and its other driving dimensions. A
 *  headless use with no document port judges the text on its own. */
function draftRefusal(featureId: string, cid: string, input: string, rule: ValueRule | undefined): string | null {
  const features = getSketchCallback('getDoc')?.()?.features ?? []
  const index = features.findIndex(f => f.id === featureId)
  const sketch = features[index]
  if (sketch?.kind !== 'sketch') return expressionRefusal(input, rule)
  const solveResults = usePartEditorStore.getState().solveResults as SolveResultsByFeature
  const scope = variableScopeAt(features, index, solveResults)
  const { value, reason } = draftDimension(
    sketch.constraints ?? [], { id: cid, value: input }, scope, laterVariablesAt(features, index, scope),
  )
  return reason ?? (value === undefined ? null : rule?.(value) ?? null)
}

/** How many operands of row `cid` are measured at a rim. */
function rimsOf(featureId: string, cid: string): number {
  const sketch = getSketchCallback('getDoc')?.()?.features?.find(f => f.id === featureId)
  if (sketch?.kind !== 'sketch') return 0
  const row = sketch.constraints?.find(c => c.id === cid)
  return row === undefined ? 0 : storedRimCount(sketch, row)
}

/** Whether the shared dialog port is live. The placement checks this before it
 *  inserts anything, so a headless abort cannot leave a committed dimension
 *  behind an open placement transaction. */
export function dimensionEditorAvailable(): boolean {
  return getSketchCallback('openDialog') !== null
}

/** The number a plain numeric literal types, or the expression text as typed.
 *  Every ordinary literal spelling (`.5`, `5.`, `+5`, `1e3`) stores a number;
 *  everything else keeps the words that explain it. */
export function dimensionInputValue(input: string): number | string {
  const trimmed = input.trim()
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)
    ? parseFloat(trimmed)
    : trimmed
}

/** The scale factor a `set_constraint_value` reply reports, or null when the
 *  write was plain. The sink returns the session Result for a live document and
 *  nothing headless, so the shape is checked rather than assumed. */
function scaledFactorOf(result: unknown): number | null {
  if (typeof result !== 'object' || result === null) return null
  const report = result as { ok?: unknown; scaled?: unknown }
  if (report.ok !== true) return null
  return typeof report.scaled === 'number' && Number.isFinite(report.scaled)
    ? report.scaled
    : null
}

/** Whether a live write left the document exactly as it stood (a dead step or
 *  a refusal), so the camera keeps the last factor it already had. */
function unchangedWriteOf(result: unknown): boolean {
  if (typeof result !== 'object' || result === null) return false
  const report = result as { ok?: unknown; noOp?: unknown }
  return report.ok === false || (report.ok === true && report.noOp === true)
}

/** The value that puts the row back exactly as the dialog found it: the stored
 *  text or number (an angle's is the number its label shows, in its authored
 *  wedge), else (a placement) the measurement the insert carried. Null when
 *  there is nothing to restore. */
function originalValue(opts: DimensionEditorOptions): number | string | null {
  return opts.storedValue ?? opts.value
}

export function openDimensionEditor(opts: DimensionEditorOptions): void {
  const { kind, placement } = opts
  const rule = opts.validatePositive === false
    ? undefined
    : kind !== undefined && isConstraintKindName(kind)
      ? dimensionValueRule(kind, rimsOf(opts.featureId, opts.cid))
      : positive
  const defaultValue = typeof opts.storedValue === 'string'
    ? opts.storedValue
    : opts.value === null
      ? undefined
      : formatDimensionInput(opts.value)
  // The switch can move between open and confirm. Keep its current role here so
  // a stale value left in the read-only box cannot be written onto a dimension
  // that now only measures.
  let isDriven = opts.driven === true
  // The box writes live: every draft the rule accepts lands on the row and
  // re-solves inside the open gesture, which banks it as one entry on OK and
  // rewinds it on Cancel. `lastWritten` is the text the row now holds.
  let lastWritten = defaultValue
  // The overall factor from the dialog's opening to the latest write. Within
  // one gesture the engine reports each factor from that gesture's opening, so
  // the latest factor is the answer; an outside edit can bank the gesture and
  // the reopen's factors count from the new opening, so only across that
  // boundary does the previous overall factor multiply the next one. The
  // camera follows once, on confirm: hopping on the "1" of "14" would
  // disorient, and a cancel rewinds the scale with no camera move at all.
  let scaledBy: number | null = null
  let gestureBase = 1
  let gestureId: string | null | undefined
  let writtenName = (opts.name ?? '').trim()
  const restoreValue = originalValue(opts)
  const writeDraft = (input: string) => {
    if (input === lastWritten) return
    // Back at the opening text, the row takes its exact original value, never
    // the rounded display, so typing away and back leaves the gesture with no
    // net change. Otherwise the text as typed when it is an expression; a plain
    // number literal stores its number. Only a fresh placement carries the
    // scale centre, so a label edit can never resize the sketch.
    const value = input === defaultValue && restoreValue !== null
      ? restoreValue
      : dimensionInputValue(input)
    const gesture = placement?.onBeforeWrite?.()
    if (typeof gesture === 'string') {
      if (gestureId !== undefined && gestureId !== null && gesture !== gestureId) {
        gestureBase = scaledBy ?? 1
      }
      gestureId = gesture
    }
    const result = getSketchCallback('onMutation')?.({
      type: 'set_constraint_value', featureId: opts.featureId, constraintId: opts.cid,
      value,
      ...(opts.rescaleAbout !== undefined && { rescale_about: opts.rescaleAbout }),
    })
    lastWritten = input
    if (!unchangedWriteOf(result)) {
      const factor = scaledFactorOf(result)
      const overall = factor === null ? gestureBase : gestureBase * factor
      scaledBy = overall === 1 ? null : overall
    }
  }
  const writeName = (input: string) => {
    const trimmed = input.trim()
    if (trimmed === writtenName) return
    const problem = nameProblem(
      getSketchCallback('getDoc')?.(),
      { kind: 'dimension', featureId: opts.featureId, constraintId: opts.cid },
      input,
    )
    if (problem !== null) return
    placement?.onBeforeWrite?.()
    getSketchCallback('onMutation')?.({
      type: 'set_constraint_name', featureId: opts.featureId, constraintId: opts.cid,
      name: trimmed === '' ? null : trimmed,
    })
    writtenName = trimmed
  }
  // Hands the accumulated scale to the camera once, on whichever path banks
  // the gesture.
  const followScale = () => {
    if (scaledBy !== null && scaledBy !== 1 && opts.rescaleAbout !== undefined) {
      opts.onScaled?.(scaledBy, opts.rescaleAbout)
    }
    scaledBy = null
  }
  const dialog: DialogState = {
    position: opts.clientPos,
    label: opts.label,
    defaultValue,
    quantity: opts.quantity,
    icon: dimensionEditorIcon(kind),
    validate: input => refusalText('Value', draftRefusal(opts.featureId, opts.cid, input, rule)),
    name: {
      defaultValue: opts.name ?? '',
      placeholder: 'name',
      validate: input => refusalText(
        'Name',
        nameProblem(
          getSketchCallback('getDoc')?.(),
          { kind: 'dimension', featureId: opts.featureId, constraintId: opts.cid },
          input,
        ),
      ),
    },
    onPreview: input => {
      if (!isDriven) writeDraft(input)
    },
    onConfirm: (input, nameInput) => {
      // The previews already wrote the accepted draft; this write is only the
      // safety net for a path that skipped them. An unchanged confirm writes
      // nothing, so opening and accepting never moves a satisfied dimension by
      // the display rounding.
      if (!isDriven) writeDraft(input)
      if (nameInput !== undefined) writeName(nameInput)
      followScale()
      opts.afterConfirm?.()
      placement?.onCommit()
    },
    // Flip side keeps the live draft and commits the gesture with it, so the
    // camera follows any scale those writes made, as OK does.
    ...(opts.onFlip && {
      extraAction: {
        label: 'Flip side',
        onClick: () => {
          followScale()
          opts.onFlip?.()
        },
        icon: iconUrl('dimension-flip'),
      },
    }),
    ...(opts.onDrivenChange !== undefined || opts.driven === true
      ? {
          toggle: {
            label: 'Driven',
            value: opts.driven ?? false,
            locked: opts.drivenLockHint !== undefined,
            hint: opts.drivenLockHint,
            onChange: (value) => {
              // Turning the reference on discards a typed value, which the
              // previews already wrote: put the original back first, so the
              // row measures from where the dialog opened and the gesture
              // carries no stray value.
              const typed = lastWritten
              if (value && !isDriven && defaultValue !== undefined) writeDraft(defaultValue)
              if (opts.onDrivenChange?.(value) === false) {
                // The row keeps its role, so the box still shows, and the row
                // takes back, the value that was typed.
                if (typed !== undefined) writeDraft(typed)
                return false
              }
              isDriven = value
            },
          },
        }
      : {}),
  }
  if (placement) dialog.onCancel = placement.onCancel
  if (!getSketchCallback('openDialog')) {
    failLoud('[dimensionEditor] openDialog: no dialog port registered, the value dialog cannot open (import stores/sketchEditorStore in the editor build)')
    return
  }
  getSketchCallback('openDialog')?.(dialog)
}
