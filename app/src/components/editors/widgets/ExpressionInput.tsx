import { useRef, useState, type ReactNode } from 'react'
import type { LengthUnit } from '@/types/cad'
import { evalExpr } from '@/kernel/evalExpr'
import { fieldAccessibleName, type Quantity } from '@/utils/fieldUnit'
import { refusalText } from '@/utils/core/statusMark'
import { PLAIN_NUMBER } from './wheelStep'
import { useWheelStep } from './useWheelStep'
import { cannotEvaluate } from '@/utils/core/valueRules'
import { UnitBox } from './UnitLabel'

interface ExpressionInputProps {
  value: string | number  // raw stored value (number or expression string)
  // A cleared deduced field reports null; other callers only ever receive a
  // number or an expression string.
  onChange: (val: string | number | null) => void
  // Variable scope (named dimensions, params). Undefined means the host has no
  // document log to read: the refusal then keeps the plain "cannot evaluate"
  // sentence instead of claiming which names are above the feature.
  context?: Record<string, number>
  // The variables defined below this one, so a forward reference is named as
  // such instead of reading as an unknown name.
  laterVariables?: Record<string, number>
  // Rule on the evaluated result: null accepts, a string is the refusal reason.
  validate?: (v: number) => string | null
  // What the value measures; the unit is drawn inside the box and said out
  // loud in the accessible name. A ratio (`none`) shows neither.
  quantity?: Quantity
  lengthUnit?: LengthUnit
  // A document-carried unit word (a variable's "mm" hint), for a quantity that
  // has no unit of its own.
  unitHint?: string
  disabled?: boolean
  ariaLabel?: string
  // Greyed-out example shown while the box is empty, for a value that is
  // deduced when left unset.
  placeholder?: string
  // The value an empty box deduces: shown in the eval slot, like a typed
  // expression's result, so the same readout always names the value in use.
  emptyValue?: number
  // Whether this is a field that is deduced when empty, so clearing it writes
  // the clear rather than reverting to the stored value.
  deduced?: boolean
  // One small button inside the box, after the unit (UnitBox).
  action?: ReactNode
  // The id of a datalist offering usual values beside the free input.
  listId?: string
}

interface DraftState {
  text: string
  // The external `value` the text was seeded from. A refused draft is stale
  // once the document moves underneath it.
  seed: string | number
}

/** A numeric field that accepts math expressions (`50+25`, `width*2`). The raw
 *  text is shown while editing; on commit it evaluates and stores either a plain
 *  number (when the input is purely numeric, for backward compatibility) or the
 *  raw expression string.
 *
 *  Without a draft the field mirrors the external `value` directly. A draft is
 *  the user's own text: a refused draft survives blur until it commits, Escape
 *  reverts it, or the external `value` changes underneath it (the document
 *  moved, so the stash is stale). A valid draft survives an external change.
 *
 *  A refused value turns the box red only; the reason is the input's hover
 *  title and accessible description, so typing does not reflow the card.
 *
 *  A `deduced` field is unset when empty: blur clears the stored key via
 *  `onChange(null)`, and `emptyValue` shows the deduced number in the eval
 *  slot as though empty were a valid expression. */
export function ExpressionInput({
  value, onChange, context, laterVariables, validate, quantity = 'none', lengthUnit = 'mm',
  unitHint, disabled, ariaLabel, placeholder, emptyValue, deduced = false, action, listId,
}: ExpressionInputProps) {
  // null = mirror external value; a held draft keeps the user's text.
  const [draft, setDraft] = useState<DraftState | null>(null)
  // Escape clears the draft and blurs in the same gesture; the blur handler
  // still closes over the old draft until the state update flushes, so it is
  // told to skip the commit instead.
  const skipBlurCommit = useRef(false)
  const raw = draft?.text ?? String(value)

  // Hover-only wheel stepping: a notch over the box (focused or not) commits
  // value +/- 1 through the field's normal path. The editing branch keeps the
  // open draft in sync so the 3D preview follows the wheel.
  const wheelRef = useWheelStep({
    readText: () => raw,
    accept: validate ? (next) => validate(next) === null : undefined,
    enabled: !disabled,
    onStep: (next) => {
      onChange(next)
      if (draft !== null) setDraft({ ...draft, text: String(next) })
    },
  })

  const trimmed = raw.trim()
  const result = evalExpr(trimmed, context)
  // An empty box is unfinished input, not a refusal: it simply does not commit.
  const reason = trimmed === '' ? null
    : isNaN(result) ? cannotEvaluate(trimmed, context, laterVariables)
    : validate ? validate(result) : null
  const valid = !isNaN(result) && reason === null
  const isExpression = trimmed !== '' && !PLAIN_NUMBER.test(trimmed)
  const refusal = refusalText('Value', reason)
  const emptyEvalValue = trimmed === '' && emptyValue !== undefined && Number.isFinite(emptyValue)
    ? emptyValue
    : null

  // A refused draft is dropped when the document's value changes (undo/redo,
  // an MCP or handle edit); a valid draft keeps the user's text and takes the
  // new value as its seed so a later refusal compares against the document now.
  if (draft !== null && draft.seed !== value) {
    if (reason !== null) setDraft(null)
    else setDraft({ ...draft, seed: value })
  }

  const commit = () => {
    if (skipBlurCommit.current) {
      skipBlurCommit.current = false
      return
    }
    if (draft === null) return
    if (trimmed === '') {
      if (deduced) {
        // A deduced field's empty box is a real value: clearing the override
        // restores the deduced one. Only a stored override needs a mutation.
        if (String(value).trim() !== '') onChange(null)
      }
      // For every other field an empty box is unfinished input, not a commit.
      setDraft(null)
      return
    }
    if (!valid) return  // keep the refused draft in the box until fixed or reverted
    onChange(PLAIN_NUMBER.test(trimmed) ? parseFloat(trimmed) : trimmed)
    setDraft(null)  // back to idle: mirror the (possibly updated) external value
  }

  return (
    <>
      {/* The box carries the unit in its own padding, so the eval readout still
          sits outside it. */}
      <UnitBox quantity={quantity} lengthUnit={lengthUnit} label={unitHint} action={action}>
        <input
          ref={wheelRef}
          type="text"
          aria-label={ariaLabel === undefined ? undefined : fieldAccessibleName(ariaLabel, quantity, lengthUnit)}
          className={`feature-field-input${reason !== null ? ' feature-field-input--error' : ''}`}
          value={raw}
          disabled={disabled}
          placeholder={placeholder}
          list={listId}
          // A stored value that no longer passes and a refused draft look alike:
          // red border, reason on hover and in the accessible description, no line.
          title={refusal ?? undefined}
          aria-invalid={reason !== null}
          aria-description={refusal ?? undefined}
          onClick={(e) => e.stopPropagation()}
          onFocus={() => {
            skipBlurCommit.current = false
            setDraft(d => d ?? { text: String(value), seed: value })
          }}
          onChange={(e) => {
            skipBlurCommit.current = false
            setDraft(d => ({ text: e.target.value, seed: d?.seed ?? value }))
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            else if (e.key === 'Escape') {
              skipBlurCommit.current = true
              setDraft(null)
              e.currentTarget.blur()
            }
            e.stopPropagation()
          }}
        />
      </UnitBox>
      {((isExpression && valid) || emptyEvalValue !== null) && (
        <span className="feature-field-eval">= {Number((emptyEvalValue ?? result).toFixed(4))}</span>
      )}
    </>
  )
}
