import type { ReactNode } from 'react'
import type { LengthUnit } from '@/types/cad'
import { unitLabel, type Quantity } from '@/utils/fieldUnit'

/**
 * The muted unit word beside a number. On its own it is inline text (the
 * feature tree's variable hint); inside a `UnitBox` the box scopes it to the
 * input's right padding, so the word never takes row width from the value.
 *
 * `hidden` is for the adornment: the input's accessible name already says the
 * unit out loud, so a screen reader must not read "mm" as well.
 */
export function UnitText({ label, hidden = false }: { label: string; hidden?: boolean }) {
  return <span className="field-unit" aria-hidden={hidden ? true : undefined}>{label}</span>
}

/** The unit of a quantity, as the schema declares it. Null (a ratio) renders
 *  nothing, which is why the schema marks a ratio `none` rather than omitting.
 *  `hidden` defaults on because a number input's accessible name already says
 *  the unit; a read-only row has no input to carry it, so it passes false. */
export function UnitLabel({ quantity, lengthUnit = 'mm', hidden = true }: {
  quantity: Quantity
  lengthUnit?: LengthUnit
  hidden?: boolean
}) {
  const label = unitLabel(quantity, lengthUnit)
  return label === null ? null : <UnitText label={label} hidden={hidden} />
}

/**
 * One number box, input and unit together: `[ 12.5 mm ]`. The unit sits in the
 * input's own right padding, so a row with a unit and a row without keep the
 * same box width. `grow` lets the box take a row's spare width; a control sized
 * by its own input (the n-gon side count in its popover) leaves it off. `action` is one small
 * `.field-action-btn` after the unit, for a step that belongs to this value only.
 */
export function UnitBox({ quantity, lengthUnit = 'mm', grow = true, label: hint, action, children }: {
  quantity: Quantity
  lengthUnit?: LengthUnit
  grow?: boolean
  // A document-carried unit word, for a quantity with no unit of its own (a
  // variable's free-form hint). Display only, exactly as the tree shows it.
  label?: string
  action?: ReactNode
  children: ReactNode
}) {
  const label = hint ?? unitLabel(quantity, lengthUnit)
  const classes = ['field-unit-box']
  if (grow) classes.push('field-unit-box--grow')
  if (label !== null) classes.push('field-unit-box--with-unit')
  if (action) classes.push('field-unit-box--with-action')
  return (
    <span className={classes.join(' ')}>
      {children}
      {label !== null && <UnitText label={label} hidden />}
      {action}
    </span>
  )
}
