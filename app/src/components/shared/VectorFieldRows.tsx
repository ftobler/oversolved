// A vector drawn as three ordinary field rows, one per axis, the way the part
// editor draws a translation or an euler rotation. One row per component gives
// each box the full row width and the standard unit slot; sharing one row
// clipped the values and squeezed the unit to a few pixels.
//
// Presentational: each box owns its text and the callers own the commit rules, so
// the document shape (a transform, a mate offset) never has to be known here.

import type { KeyboardEvent, ReactNode } from 'react'
import type { Quantity } from '@/utils/fieldUnit'
import { WheelNumberInput } from '@/components/editors/widgets/WheelNumberInput'
import '@/components/shared/VectorFieldRows.css'

interface VectorFieldRowsProps {
  // The group caption above the axis rows, e.g. "Position".
  label: string
  // Bare axis letters in row order, e.g. ['X', 'Y', 'Z'].
  axes: readonly string[]
  // The document's number per axis as text, in the same order as `axes`.
  values: readonly string[]
  quantity: Quantity
  // The accessible name prefix, so each box reads "<prefix> <axis>".
  ariaPrefix: string
  placeholder?: string
  // One small button inside an axis's box, after the unit (UnitBox).
  action?: (index: number) => ReactNode
  onChange: (index: number, raw: string) => void
  onStep: (index: number, next: number) => void
  onBlur?: (index: number) => void
  onKeyDown?: (index: number, event: KeyboardEvent<HTMLInputElement>) => void
}

export function VectorFieldRows({
  label, axes, values, quantity, ariaPrefix, placeholder, action, onChange, onStep, onBlur, onKeyDown,
}: VectorFieldRowsProps) {
  return (
    <div className="vector-field-rows">
      <span className="vector-field-caption">{label}</span>
      {axes.map((axis, i) => (
        <div className="feature-field-row" key={axis}>
          <span className="feature-field-label">{axis}</span>
          <WheelNumberInput
            ariaLabel={`${ariaPrefix} ${axis}`}
            value={values[i] ?? ''}
            placeholder={placeholder}
            quantity={quantity}
            action={action?.(i)}
            onChange={raw => onChange(i, raw)}
            onStep={next => onStep(i, next)}
            onBlur={() => onBlur?.(i)}
            onKeyDown={event => onKeyDown?.(i, event)}
          />
        </div>
      ))}
    </div>
  )
}
