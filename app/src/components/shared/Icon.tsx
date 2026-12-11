import type { CSSProperties, HTMLAttributes } from 'react'
import { iconMaskUrl } from '@/components/shared/iconMask'
import '@/components/shared/Icon.css'

/**
 * A generated icon (oversolved/icons/, `just icons`) drawn in `currentColor`:
 * the SVG is the alpha mask of a span filled with the text colour, so an icon
 * always wears the colour of the label or button it sits in (the Lit study's
 * rule, design/ui-style-lit/RECONCILE.md "Icon tint"). State colours (hover,
 * active, editing, disabled) are a `color`, inherited from the button or set
 * on the icon's own class, never a filter.
 *
 * The URL travels as the `--icon-url` custom property; Icon.css turns it into
 * the mask. `label` names an icon that stands alone (an icon-only button, a
 * bare glyph); without one the icon is decorative and hidden from assistive
 * tech, because the text beside it already says what it means.
 */
export interface IconProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  // Absent keeps the icon's box but paints nothing: unmasked, the span would
  // fill as a solid square of the text colour.
  src: string | undefined
  label?: string
  // Square size in px, for the few callers that sized the old `<img>` by attribute.
  size?: number
}

export function Icon({ src, label, size, className, style, ...rest }: IconProps) {
  const merged = {
    ...(src ? { '--icon-url': iconMaskUrl(src) } : { visibility: 'hidden' }),
    ...(size !== undefined && { width: size, height: size }),
    ...style,
  } as CSSProperties
  const a11y = label
    ? { role: 'img', 'aria-label': label }
    : { 'aria-hidden': true as const }
  return (
    <span
      {...rest}
      {...a11y}
      className={className ? `icon ${className}` : 'icon'}
      style={merged}
    />
  )
}
