// The one dimension value editor. A freshly placed dimension and a dimension
// label's double-click open the same dialog: the label, the expression input,
// the kind's value rule, the displayed angle supplement and Flip side all come
// from here, so the two entry points cannot drift apart.
import { laterVariablesAt, variableScopeAt } from '@/kernel/features/variable'
import type { Quantity } from '@/utils/fieldUnit'
import { refusalText } from '@/utils/core/statusMark'
import { expressionRefusal, positive } from '@/utils/core/valueRules'
import { dimensionValueRule } from '@/utils/core/dimensionValueRules'
import { isConstraintKindName } from '@/wasm-kernel/codec'
import { CONSTRAINT_BY_KIND, DIMENSION_TOOL_ICON } from '@/registry/constraintRegistry'
import { iconUrl } from '@/utils/core/iconUrl'
import { getSketchCallback } from './sketchEditorCallbacks'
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
  // The number the label shows (an angle's displayed supplement included), or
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
  // False for a dimension whose value may be zero (the angle, a radial gap).
  validatePositive?: boolean
  // Directional dimensions only: swaps the side the value pins.
  onFlip?: () => void
  // A placement's dialog owns the gesture: confirm commits the transaction,
  // Escape or Cancel rewinds it. An edit of an existing label owns neither.
  placement?: {
    onCommit: () => void
    onCancel: () => void
  }
  // A fresh placement only: the sketch-local centre the reducer may scale an
  // otherwise unreferenced sketch about, so the first typed length fits. A
  // label edit leaves it out and is a plain value write.
  rescaleAbout?: [number, number]
  // Runs when the value write reports it scaled the sketch by `factor` about
  // `centre`: the placement's camera follows the new size.
  onScaled?: (factor: number, centre: [number, number]) => void
  // The reference-dimension toggle. A preset-and-locked switch says the probe
  // found the measurement already implied by the other constraints.
  driven?: boolean
  drivenLockHint?: string
  onDrivenChange?: (driven: boolean) => boolean | void
  // Runs after the value branch of confirm, for an edit dialog whose probe
  // requires the row itself to become driven.
  afterConfirm?: () => void
}

/** The variable scope visible to a feature's expression fields: the same
 *  earlier-variable fold the builder gives the solve, plus the names defined
 *  below it, so a forward reference is named rather than reported as a syntax
 *  error. Null in a headless use with no document port. */
function expressionScope(featureId: string): {
  context: Record<string, number>
  later: Record<string, number>
} | null {
  const doc = getSketchCallback('getDoc')?.()
  if (!doc) return null
  const features = doc.features ?? []
  const index = features.findIndex(f => f.id === featureId)
  if (index < 0) return null
  const context = variableScopeAt(features, index)
  return { context, later: laterVariablesAt(features, index, context) }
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

export function openDimensionEditor(opts: DimensionEditorOptions): void {
  const { kind, placement } = opts
  const rule = opts.validatePositive === false
    ? undefined
    : kind !== undefined && isConstraintKindName(kind)
      ? dimensionValueRule(kind)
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
  const dialog: DialogState = {
    position: opts.clientPos,
    label: opts.label,
    defaultValue,
    quantity: opts.quantity,
    icon: dimensionEditorIcon(kind),
    validate: input => {
      const scope = expressionScope(opts.featureId)
      return refusalText('Value', expressionRefusal(input, rule, scope?.context, scope?.later))
    },
    onConfirm: input => {
      // An unchanged confirm keeps the exact stored value. A placement has
      // already inserted the measured value, so the confirm is only the commit;
      // an edit of a rounded label would otherwise write the rounding back and
      // move a satisfied dimension.
      if (!isDriven && input !== defaultValue) {
        // Store the text as typed when it is an expression; a plain number
        // literal still stores its number. Only a fresh placement carries the
        // scale centre, so a later label edit can never resize the sketch.
        const result = getSketchCallback('onMutation')?.({
          type: 'set_constraint_value', featureId: opts.featureId, constraintId: opts.cid,
          value: dimensionInputValue(input),
          ...(opts.rescaleAbout !== undefined && { rescale_about: opts.rescaleAbout }),
        })
        const factor = scaledFactorOf(result)
        if (factor !== null && opts.rescaleAbout !== undefined) {
          opts.onScaled?.(factor, opts.rescaleAbout)
        }
      }
      opts.afterConfirm?.()
      placement?.onCommit()
    },
    ...(opts.onFlip && {
      extraAction: { label: 'Flip side', onClick: opts.onFlip, icon: iconUrl('dimension-flip') },
    }),
    ...(opts.onDrivenChange !== undefined || opts.driven === true
      ? {
          toggle: {
            label: 'Driven',
            value: opts.driven ?? false,
            locked: opts.drivenLockHint !== undefined,
            hint: opts.drivenLockHint,
            onChange: (value) => {
              isDriven = value
              return opts.onDrivenChange?.(value)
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
