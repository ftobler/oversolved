import { useState, type ReactNode } from 'react'
import type { LengthUnit } from '@/types/cad'
import { fieldAccessibleName, type Quantity } from '@/utils/fieldUnit'
import { useWheelStep } from './useWheelStep'
import { UnitBox } from './UnitLabel'

interface WheelNumberInputProps {
  // The document's number as text, '' for unset. It shows whenever the user has
  // no text of their own in the box.
  value: string
  ariaLabel?: string
  className?: string
  placeholder?: string
  disabled?: boolean
  min?: number
  max?: number
  title?: string
  // What the value measures; the unit is drawn inside the box. `none` (the
  // default) leaves a bare number, which a ratio or a compound row wants.
  quantity?: Quantity
  // The document's unit for a length. An assembly has none and is millimetres.
  lengthUnit?: LengthUnit
  // Whether the box takes its row's spare width (a dialog field) or stays as
  // wide as its input (the n-gon side count in its popover).
  grow?: boolean
  // One small button inside the box, after the unit (UnitBox).
  action?: ReactNode
  style?: React.CSSProperties
  // The field's own validation; when provided and rejecting a candidate value
  // the wheel notch is swallowed (no commit) so the wheel holds at the boundary.
  accept?: (next: number) => boolean
  // '' (the box was emptied) or a complete number, never a half-typed one and
  // never minus zero, whose sign would survive into the saved file.
  onChange: (raw: string) => void
  onStep: (next: number) => void
  onBlur?: React.FocusEventHandler<HTMLInputElement>
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void
  onPointerDown?: (e: React.PointerEvent<HTMLInputElement>) => void
}

// What the user has typed since entering the box. A half-typed number ('-',
// '1e') has no text to keep: the element shows it but reports ''.
interface Draft {
  text: string
  halfTyped: boolean
}

function sameNumber(a: string, b: string): boolean {
  if (a === '' || b === '') return a === b
  return Number(a) === Number(b)
}

/** A bare `type="number"` input wired to the same wheel-step behaviour as
 *  `ExpressionInput`, via the shared `useWheelStep` hook. The box reads its own
 *  text for the step, so an in-progress edit is respected and a half-typed value
 *  is left alone. Commits through the caller's normal `onStep` path.
 *
 *  The box owns its text while it is typed in: callers may write every keystroke
 *  to the document and hand the number back, and `-0` or `1.0` still stays as
 *  typed. A `value` that is a different number replaces the text (undo, a step),
 *  and leaving the box shows `value` again. A caller that reuses one box for
 *  another subject keys it, because two subjects can hold the same number. */
export function WheelNumberInput({
  value, ariaLabel, className = 'feature-field-input', placeholder, disabled, min, max, title,
  quantity = 'none', lengthUnit = 'mm', grow = true, action, style, accept, onChange, onStep,
  onBlur, onKeyDown, onPointerDown,
}: WheelNumberInputProps) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const [syncedValue, setSyncedValue] = useState(value)
  if (syncedValue !== value) {
    setSyncedValue(value)
    if (draft && (draft.halfTyped || !sameNumber(draft.text, value))) setDraft(null)
  }

  const read = (input: HTMLInputElement) => {
    // The browser reports a half-typed number as '' too; only this flag tells it
    // from an emptied box, which means "unset".
    if (input.validity.badInput) {
      setDraft({ text: '', halfTyped: true })
      return
    }
    const text = input.value
    setDraft({ text, halfTyped: false })
    onChange(text !== '' && Number(text) === 0 ? '0' : text)
  }

  const ref = useWheelStep({
    readText: () => ref.current?.value ?? '',
    accept,
    enabled: !disabled,
    onStep,
  })
  return (
    <UnitBox quantity={quantity} lengthUnit={lengthUnit} grow={grow} action={action}>
      <input
        ref={ref}
        type="number"
        className={className}
        aria-label={ariaLabel === undefined ? undefined : fieldAccessibleName(ariaLabel, quantity, lengthUnit)}
        placeholder={placeholder}
        disabled={disabled}
        min={min}
        max={max}
        title={title}
        style={style}
        value={draft?.text ?? value}
        onChange={(e) => read(e.currentTarget)}
        // Deleting a lone '-' goes from '' to '', which React does not count as
        // a change, yet it is what empties the box.
        onInput={(e) => {
          const input = e.currentTarget
          if (draft?.halfTyped && input.value === '' && !input.validity.badInput) read(input)
        }}
        onBlur={(e) => {
          onBlur?.(e)
          // React writes only a value that reads differently, so it would leave a
          // '-' in an unset box and '1.' over a 1. The element is rewritten here,
          // by way of '' because a browser may skip an equal value as well.
          const input = e.currentTarget
          if (draft || input.validity.badInput) {
            input.value = ''
            input.value = value
          }
          setDraft(null)
        }}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
      />
    </UnitBox>
  )
}
