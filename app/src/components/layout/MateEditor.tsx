// The mate authoring body (Stage 8). Two reference chips and the parameters the
// mate's kind actually reads. Rendered in the assembly editor's right edit card
// (AssemblyEditPanel), inside its `.feature-edit-panel-body`; the tree row keeps
// the pink `.editing` highlight and its own OK/Cancel pair and grows no form, so
// this component owns only the fields, mirroring the part editor's feature
// editor bodies. Renaming is deliberately absent: it lives in the row's tridot
// menu, where every other feature in the app renames.
//
// The chips are NOT the part editor's PickChip: that one consumes
// sketchEditorStore's normalSelection, which the assembly scene never writes.
// Here a chip arms `assemblyStore.activeMateField`, and the viewport's aimed
// candidate is written into the mate's slot as the user clicks and cycles. So
// the chip shows what the document holds, always, rather than a parallel
// selection that could drift from it.
//
// Presentational: every mutation leaves through a callback, so the panel's logic
// (mateKinds.ts, assemblyMutations.ts) stays viewport-free and unit-tested.

import { useEffect, useState } from 'react'
import removeIcon from '@/assets/icons/dialog-cancel.svg'
import addQuarterTurnIcon from '@/assets/icons/angle-add-90.svg'
import { Icon } from '@/components/shared/Icon'
import { Switch } from '@/components/shared/Switch'
import '@/components/sketch/PickChip.css'
import type { MateFeatureDef, MateOffsetVec, MateRef, MateRefField } from '@/types/cad'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import type { MateFieldTarget } from '@/stores/assemblyStore'
import { currentMateResult } from '@/utils/core/assemblyStatus'
import type { MateParamPatch } from '@/utils/assemblyMutations'
import {
  MATE_PARAM_LABELS, isMateRefEmpty, mateLimitIsAngle, mateOffsetIsAxial, mateParamLabel, mateParams,
  mateRefLabel, normalizeMateAngleDeg, type MateParam,
} from '@/utils/mateKinds'
import { ReverseButton } from '@/components/editors/widgets/ReverseButton'
import { WheelNumberInput } from '@/components/editors/widgets/WheelNumberInput'
import { VectorFieldRows } from '@/components/shared/VectorFieldRows'

interface MateEditorProps {
  featureId: string
  mate: MateFeatureDef
  // The whole solve status: the editor gates the mate's entry against the
  // document's current refs and params, so deferred edits never inherit a
  // stale verdict.
  status?: AssemblySolveStatus | null
  activeField: MateFieldTarget | null
  labelFor?: (handle: string) => string | undefined
  // The geometry class behind an anchor id, read from the solve's tables by the
  // page. Without it a picked ref can only be labelled "missing".
  kindOf?: (ref: MateRef) => string | undefined
  onArmField: (target: MateFieldTarget | null) => void
  // Clearing a picked slot is a document mutation, so the panel reports which
  // field to release and re-arms it; the page only runs the clear operation.
  onClearRef: (field: MateRefField) => void
  onUpdate: (patch: MateParamPatch) => void
  // The mate's id while the pointer or keyboard focus is on the Flip row, null
  // when it leaves. Must be stable, or every render re-announces the row.
  onFlipRowActive?: (mateId: string | null) => void
}

const REF_FIELDS: readonly MateRefField[] = ['ref_a', 'ref_b']
const REF_TITLES: Record<MateRefField, string> = { ref_a: 'Reference A', ref_b: 'Reference B' }

// Wears the part editor's pick-chip classes so the two look identical; the
// mate-ref-chip class carries the sibling arming/remove layout, and reference B
// takes the violet-blue slot class so the two picks read apart.
function chipClass(ref: MateRef, picking: boolean, field: MateRefField): string {
  const parts = ['feature-pick-chip', 'mate-ref-chip']
  if (field === 'ref_b') parts.push('mate-ref-chip--b')
  if (isMateRefEmpty(ref)) parts.push('empty')
  if (picking) parts.push('picking')
  return parts.join(' ')
}

// A held reference takes the part chip's fault looks: one the solve could not
// find any more (stale, kept for a manual re-pick rather than retargeted) is
// unresolved, and a mate that failed with its references found marks them
// failed; the status card under the panel says why. An unpicked slot has no
// chip, so it never borrows either alarm.
function chipFaultClass(stale: boolean, failed: boolean): string {
  if (stale) return ' unresolved'
  if (failed) return ' failed'
  return ''
}

/** The scalar params ride NumberOrExpr; expression binding is not wired yet, so a
 *  formula authored elsewhere is shown blank and edited as a number. */
function numericValue(v: unknown): string {
  return typeof v === 'number' ? String(v) : ''
}

/** A box's report as a param value: emptied means "unset", never zero, and
 *  `undefined` is what `updateMate` deletes the key for. */
function typedNumber(raw: string): number | undefined {
  return raw === '' ? undefined : Number(raw)
}

const OFFSET_AXES = ['x', 'y', 'z'] as const
const OFFSET_LABELS = ['X', 'Y', 'Z'] as const

/**
 * One axis folded into the stored offset. An unset axis is an ABSENT component,
 * never a zero: `mateOffsetVector` reads a missing component as 0 anyway, so
 * writing one would only be YAML noise, and unsetting the last one must leave
 * `offset` unset rather than `{x: 0, y: 0, z: 0}`.
 */
function withOffsetAxis(offset: MateOffsetVec | null, index: number, value: number | undefined): MateOffsetVec | undefined {
  const vec: MateOffsetVec = {}
  OFFSET_AXES.forEach((axis, i) => {
    const component = i === index ? value : offset?.[axis]
    if (component !== undefined) vec[axis] = component
  })
  return Object.keys(vec).length > 0 ? vec : undefined
}

/** The reverse toggle of one offset box. A mate has no direction field: the sign
 *  of the number is the direction, so this only changes that sign. */
function offsetReverse(value: unknown, onReverse: (next: number) => void, axis?: string) {
  const current = typeof value === 'number' ? value : 0
  return (
    <ReverseButton
      label={axis === undefined ? undefined : `Reverse direction ${axis}`}
      reversed={current < 0}
      disabled={current === 0}
      onClick={() => onReverse(-current)}
    />
  )
}

interface FlipRowProps {
  mateId: string
  checked: boolean
  onChange: (next: boolean) => void
  onActive?: (mateId: string | null) => void
}

/** The Flip switch, which also tells the viewport when the user is on it. */
function FlipRow({ mateId, checked, onChange, onActive }: FlipRowProps) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const active = hovered || focused
  // An effect, not the handlers, reports it: Escape closes the card and a kind
  // change drops the row without a leave or blur event, and the cleanup covers
  // both.
  useEffect(() => {
    if (!active || !onActive) return
    onActive(mateId)
    return () => onActive(null)
  }, [active, mateId, onActive])
  return (
    <label
      className="feature-field-row"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      // Keyboard focus only: a mouse click leaves the switch focused, which
      // would keep the line bright after the pointer has gone.
      onFocus={e => { if (e.target.matches(':focus-visible')) setFocused(true) }}
      onBlur={() => setFocused(false)}
    >
      <span className="feature-field-label">{MATE_PARAM_LABELS.flip}</span>
      <Switch label={MATE_PARAM_LABELS.flip} checked={checked} onChange={onChange} />
    </label>
  )
}

export function MateEditor({
  featureId, mate, status, activeField, labelFor, kindOf, onArmField, onClearRef, onUpdate, onFlipRowActive,
}: MateEditorProps) {
  const result = currentMateResult(status, { id: featureId, ...mate })
  const staleRefs = new Set(result?.staleRefs ?? [])

  // Which control `offset` gets is decided by the AUTHORED SHAPE first, and only
  // then by the kind. A document is always shown in the form it actually holds,
  // so nothing on screen has to be reconstructed from data that is not there.
  //
  // The legacy bare number is the case that forces this. It means "this distance
  // along A's anchor axis", and that axis is resolved inside the solve, from
  // geometry this panel does not have -- so there is no honest fixed x/y/z to
  // put in three boxes. Decomposing it would need an axis we would have to
  // invent, and inventing one MOVES THE PART. So a legacy scalar keeps its
  // single box, showing the number the document really holds, and converting to
  // a vector is left to the user: clear the box, and the triple takes over. That
  // is lossless in both directions and never fabricates a component.
  const offsetVec = mate.offset && typeof mate.offset === 'object' ? mate.offset : null
  const legacyScalarOffset = typeof mate.offset === 'number'
  const axialOnly = mateOffsetIsAxial(mate.kind)
  const offsetTriple = offsetVec !== null || (!legacyScalarOffset && !axialOnly)
  const setOffsetAxis = (index: number, value: number | undefined) =>
    onUpdate({ offset: withOffsetAxis(offsetVec, index, value) })

  // The two bounds keep their own text here, unlike the other boxes: a refused
  // pair is never written, and its text has to stay on screen with the reason.
  const limitValues = [numericValue(mate.limit_min), numericValue(mate.limit_max)]
  const limitKey = `${featureId}|${limitValues[0]}|${limitValues[1]}`
  const [limitText, setLimitText] = useState<string[]>(limitValues)
  const [limitSyncedFor, setLimitSyncedFor] = useState(limitKey)
  if (limitSyncedFor !== limitKey) {
    setLimitSyncedFor(limitKey)
    setLimitText(limitValues)
  }

  // A bound's authored form on the solver's coordinate: a slide distance is
  // already in the wire frame; a rotating degree value must be the signed
  // (-180, 180] spelling, because folding an endpoint on its own changes the
  // constraint (a max of 181 allows everything, a max of -179 pins a tiny arc).
  // The empty string is an open end, and a half-typed box is not a number.
  const limitCanonical = (text: string): number | undefined => {
    if (text.trim() === '') return undefined
    const n = Number(text)
    return Number.isFinite(n) ? n : undefined
  }
  const limitEndpointError = (values: (number | undefined)[]): string | null => {
    if (!mateLimitIsAngle(mate.kind)) return null
    for (const value of values) {
      if (value !== undefined && (value <= -180 || value > 180)) {
        return 'A rotating bound must be inside (-180, 180] degrees.'
      }
    }
    return null
  }
  // The loader and the drive refuse a pair whose minimum exceeds its maximum;
  // the editor must not author one, or the next open rejects the whole document.
  const limitPairError = (minText: string, maxText: string): string | null => {
    const min = limitCanonical(minText)
    const max = limitCanonical(maxText)
    if (min === undefined || max === undefined || min <= max) return null
    return 'Min must not exceed max.'
  }
  const limitRangeError = (minText: string, maxText: string): string | null =>
    limitEndpointError([limitCanonical(minText), limitCanonical(maxText)]) ??
    limitPairError(minText, maxText)
  const limitRangeMessage = limitRangeError(limitText[0], limitText[1])

  const commitLimit = (index: number, raw: string) => {
    const next = index === 0 ? [raw, limitText[1]] : [limitText[0], raw]
    setLimitText(next)
    const key = index === 0 ? 'limit_min' : 'limit_max'
    if (raw.trim() === '') { onUpdate({ [key]: undefined } as MateParamPatch); return }
    const canonical = limitCanonical(raw)
    // An unrepresentable or inverted pair stays on screen for the user to fix
    // rather than reaching a document the loader will refuse.
    if (canonical === undefined || limitRangeError(next[0], next[1]) !== null) return
    onUpdate({ [key]: canonical } as MateParamPatch)
  }

  const stepLimit = (index: number, n: number) => {
    const next = index === 0 ? [String(n), limitText[1]] : [limitText[0], String(n)]
    setLimitText(next)
    if (limitRangeError(next[0], next[1]) !== null) return
    onUpdate({ [index === 0 ? 'limit_min' : 'limit_max']: n } as MateParamPatch)
  }

  // Overflow cleans itself up: the +90 button steps forever and lands back in
  // [0, 360); shift-click steps back, so no second button is needed. Not used by
  // the box's per-keystroke commit, which would rewrite '-9' into 351 before the
  // user could type the '0' after it.
  const commitAngle = (next: number) => {
    onUpdate({ angle: normalizeMateAngleDeg(next) })
  }

  const renderParam = (param: MateParam) => {
    if (param === 'flip') {
      return (
        <FlipRow
          key={param}
          mateId={featureId}
          checked={!!mate.flip}
          onChange={next => onUpdate({ flip: next || undefined })}
          onActive={onFlipRowActive}
        />
      )
    }
    if (param === 'offset') {
      if (offsetTriple) {
        return (
          <div key={param} className="mate-param-offset">
            <VectorFieldRows
              label={MATE_PARAM_LABELS.offset}
              axes={OFFSET_LABELS}
              values={OFFSET_AXES.map(axis => numericValue(offsetVec?.[axis]))}
              quantity="length"
              ariaPrefix={MATE_PARAM_LABELS.offset}
              placeholder="0"
              action={i => offsetReverse(
                offsetVec?.[OFFSET_AXES[i]], next => setOffsetAxis(i, next), OFFSET_LABELS[i],
              )}
              onChange={(i, raw) => setOffsetAxis(i, typedNumber(raw))}
              onStep={setOffsetAxis}
            />
            {/* A vector authored on a kind that reduces it to one distance:
                the boxes stay editable so the data can be fixed or cleared;
                the quick doc carries the rule that only A's axis component is
                read. */}
          </div>
        )
      }
      return (
        <div key={param} className="mate-param-offset">
            <label className="feature-field-row">
              <span className="feature-field-label">{MATE_PARAM_LABELS.offset}</span>
              <WheelNumberInput
                ariaLabel={MATE_PARAM_LABELS.offset}
                value={numericValue(mate.offset)}
                placeholder="0"
                quantity="length"
                action={offsetReverse(mate.offset, next => onUpdate({ offset: next }))}
                onChange={raw => onUpdate({ offset: typedNumber(raw) })}
                onStep={n => onUpdate({ offset: n })}
              />
            </label>
        </div>
      )
    }
    if (param === 'angle') {
      const current = typeof mate.angle === 'number' ? mate.angle : 0
      return (
        <label key={param} className="feature-field-row">
          <span className="feature-field-label">{MATE_PARAM_LABELS.angle}</span>
          <WheelNumberInput
            action={
              <button
                type="button"
                className="field-action-btn"
                aria-label="Add 90 degrees"
                title="Add 90°, shift-click subtracts 90°"
                onClick={e => commitAngle(current + (e.shiftKey ? -90 : 90))}
              >
                <Icon src={addQuarterTurnIcon} />
              </button>
            }
            ariaLabel={MATE_PARAM_LABELS.angle}
            value={numericValue(mate.angle)}
            placeholder={mate.kind === 'rotating' ? 'free' : '0'}
            quantity="angle"
            // Committed unnormalised so a negative stays typeable; the roll
            // residual wraps either way, so the document is never wrong in
            // between, only unnormalised.
            onChange={raw => onUpdate({ angle: typedNumber(raw) })}
            onStep={n => onUpdate({ angle: n })}
            // Entry is finished: fold whatever was typed into [0, 360). 270
            // and -90 name the same roll (mate_residuals.rs wraps the
            // difference), so this is a display normalisation, not a change
            // of pose.
            onBlur={() => {
              if (typeof mate.angle !== 'number') return
              const normalized = normalizeMateAngleDeg(mate.angle)
              if (normalized !== mate.angle) onUpdate({ angle: normalized })
            }}
          />
        </label>
      )
    }
    if (param === 'limit_min' || param === 'limit_max') {
      const index = param === 'limit_min' ? 0 : 1
      const label = mateParamLabel(mate.kind, param)
      return (
        <div key={param} className="mate-param-limit">
          <label className="feature-field-row">
            <span className="feature-field-label">{label}</span>
            <WheelNumberInput
              ariaLabel={label}
              value={limitText[index]}
              placeholder="open"
              quantity={mateLimitIsAngle(mate.kind) ? 'angle' : 'length'}
              onChange={raw => commitLimit(index, raw)}
              onStep={n => stepLimit(index, n)}
              // Entry is finished: commit the canonical text even if the value
              // arrived without a change event (a hand-edited document). A
              // bound outside the representable range stays on screen with the
              // reason and is not written.
              onBlur={() => {
                const typed = limitCanonical(limitText[index])
                if (typed === undefined) return
                const next = index === 0
                  ? [String(typed), limitText[1]]
                  : [limitText[0], String(typed)]
                // A refused entry was never written; show the pair the document
                // really holds instead of leaving the rejected text on screen.
                if (limitRangeError(next[0], next[1]) !== null) {
                  setLimitText([numericValue(mate.limit_min), numericValue(mate.limit_max)])
                  return
                }
                setLimitText(next)
                const current = index === 0 ? mate.limit_min : mate.limit_max
                if (current !== typed) onUpdate({ [param]: typed } as MateParamPatch)
              }}
            />
          </label>
          {param === 'limit_max' && limitRangeMessage !== null && (
            <span className="mate-param-error">{limitRangeMessage}</span>
          )}
        </div>
      )
    }
    return (
      <label key={param} className="feature-field-row">
        <span className="feature-field-label">{MATE_PARAM_LABELS[param]}</span>
        <WheelNumberInput
          value={numericValue(mate[param])}
          placeholder="0"
          // Radius is a length; Ratio is a true ratio and shows no unit.
          quantity={param === 'radius' ? 'length' : 'none'}
          onChange={raw => onUpdate({ [param]: typedNumber(raw) } as MateParamPatch)}
          onStep={n => onUpdate({ [param]: n } as MateParamPatch)}
        />
      </label>
    )
  }

  return (
    // Clicks inside the editor must not bubble to the row, whose onClick would
    // re-select the mate and disarm the field a chip just armed.
    <div className="mate-editor" onClick={e => e.stopPropagation()}>
      {REF_FIELDS.map(field => {
        const picking = activeField?.featureId === featureId && activeField.field === field
        const empty = isMateRefEmpty(mate[field])
        return (
          // Stacked like the part editor's pick fields: a reference string is far
          // wider than the shared label-column token leaves room for.
          <div key={field} className="feature-field-row feature-field-row--stacked">
            <span className="feature-field-label">{REF_TITLES[field]}</span>
            {/* Two sibling buttons inside an unlabelled shell: the arming
                button fills the pill and the Remove button sits beside it. A
                button cannot contain another interactive control, and a
                role="button" wrapper would hide its descendants from the
                accessibility tree for the same reason. */}
            <div className={chipClass(mate[field], picking, field)}>
              {empty ? (
                <button
                  type="button"
                  className="feature-pick-chip-empty-text mate-ref-arm"
                  aria-pressed={picking}
                  onClick={() => onArmField(picking ? null : { featureId, field })}
                >
                  {mateRefLabel(mate[field], labelFor, kindOf)}
                </button>
              ) : (
                <span className={`feature-pick-chip-item${chipFaultClass(staleRefs.has(field), !!result?.error)}`}>
                  <button
                    type="button"
                    className="feature-pick-chip-item-text mate-ref-arm"
                    aria-pressed={picking}
                    onClick={() => onArmField(picking ? null : { featureId, field })}
                  >
                    {mateRefLabel(mate[field], labelFor, kindOf)}
                  </button>
                  {/* The same remove affordance as PickChip. It clears first
                      and then arms this slot, so the next click picks again;
                      stopping the click keeps the sibling button from toggling
                      the field it just armed. */}
                  <button
                    type="button"
                    className="feature-pick-chip-item-remove"
                    title="Remove"
                    onClick={e => {
                      e.stopPropagation()
                      onClearRef(field)
                      onArmField({ featureId, field })
                    }}
                  ><Icon src={removeIcon} /></button>
                </span>
              )}
            </div>
          </div>
        )
      })}

      {/* The mate's own cause (an unsupported kind, a solver trap) is not
          drawn here: the tree heads this editor with the row's mark, the same
          status line every feature, part and mate editor gets. */}

      {/* Keyed by the mate: the next one can hold the same numbers, and text
          half typed for this one must not stay in its boxes. */}
      <div key={featureId} className="mate-param-list">{mateParams(mate.kind).map(renderParam)}</div>
    </div>
  )
}
