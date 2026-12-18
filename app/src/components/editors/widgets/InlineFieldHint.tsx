import type { ReactNode } from 'react'

/**
 * A single live line under a field control, aligned to the input column. Its
 * full text stays in the title when the line is clamped with an ellipsis; the
 * CSS placement reads the shared label-width and row-gap tokens, never a fixed
 * pixel offset. A hint with actions passes them as children and names the
 * whole line in `title`.
 */
export function InlineFieldHint({
  text, className, children,
}: {
  text: string
  className?: string
  children?: ReactNode
}) {
  const classes = ['feature-field-hint', 'feature-field-hint--input', className]
    .filter(Boolean)
    .join(' ')
  return (
    <span className={classes} title={text}>
      {children ?? text}
    </span>
  )
}
