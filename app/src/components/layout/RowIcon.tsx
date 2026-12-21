import type { ReactNode } from 'react'
import type { RowLevel } from '@/utils/core/statusMark'

const LEVEL_LABEL: Record<RowLevel, string> = { error: 'Error', warning: 'Warning', free: 'Free' }

/**
 * The icon column of every tree row (features, parts, mates, drawing views):
 * the row's icon, with the item's health as a dot on its corner (the Lit
 * study's FeatureRow badge). Status never colours the label, so the badge is
 * the row's only health cue; the message stays on the label's hover title.
 * An assembly part row also takes the `free` dot when it can still move.
 *
 * The icon is a masked span filled with `currentColor`, so the dot cannot be
 * drawn into it: it is a sibling laid over the icon's corner. The look lives
 * with the row states in pages/Part.css, which rings the dot in the row's fill.
 */
export function RowIcon({ level = null, children }: { level?: RowLevel | null; children: ReactNode }) {
  return (
    <span className="row-icon">
      {children}
      {level && <span className={`row-badge row-badge--${level}`} role="img" aria-label={LEVEL_LABEL[level]} />}
    </span>
  )
}
