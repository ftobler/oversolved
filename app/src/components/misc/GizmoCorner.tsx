import { forwardRef, type ButtonHTMLAttributes, type CSSProperties, type ReactNode, type SyntheticEvent } from 'react'
import homeIcon from '@/assets/icons/gizmo-home.svg'
import { Icon } from '@/components/shared/Icon'
import { GIZMO_COLOR_FACE, GIZMO_COLOR_HOVER } from '@/components/misc/gizmoColors'
import { shortcutFor } from '@/utils/core/keybindings'
import './GizmoCorner.css'

// The glyph buttons in the view cube's corner row are one control: a 24px
// hit square holding a 16px glyph, with no chrome of its own. The shape is
// inline rather than in the sheet so a card that renders one alone keeps it,
// and so the buttons cannot drift apart. The colours travel as custom
// properties set from the shared constants: the cube canvas paints the same
// greys, and CSS is free to switch them on hover.
type GizmoCornerButtonStyle = CSSProperties & { '--gizmo-face': string; '--gizmo-hover': string }

const GIZMO_CORNER_BUTTON_STYLE: GizmoCornerButtonStyle = {
  width: 24,
  height: 24,
  padding: 0,
  // The longhands, not the `border` shorthand: jsdom's cssstyle drops a
  // shorthand `none`, while these leave a zero-width transparent edge both a
  // browser and the shared computed-style pin can read.
  borderStyle: 'none',
  borderWidth: 0,
  borderColor: 'transparent',
  backgroundColor: 'transparent',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  pointerEvents: 'auto',
  '--gizmo-face': GIZMO_COLOR_FACE,
  '--gizmo-hover': GIZMO_COLOR_HOVER,
}

export interface GizmoCornerButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  // The tip and the accessible name carry the same word on purpose: the
  // buttons look exactly alike, and what they do is the only difference.
  label: string
  icon: string
  // The bound key, shown in the tip only ("Home (F)"), the "Fit sheet (F)"
  // convention: the accessible name stays the plain word.
  shortcut?: string
}

export const GizmoCornerButton = forwardRef<HTMLButtonElement, GizmoCornerButtonProps>(
  function GizmoCornerButton({ label, icon, shortcut, className, style, onKeyDown, ...rest }, ref) {
    return (
      <button
        {...rest}
        ref={ref}
        type="button"
        className={className ? `gizmo-corner-btn ${className}` : 'gizmo-corner-btn'}
        style={{ ...GIZMO_CORNER_BUTTON_STYLE, ...style }}
        // TooltipLayer anchors on [data-tip]; the aria-label is the same word
        // for a reader that never sees the tip. No title: the native tip must
        // not draw beside the styled one.
        data-tip={shortcut ? `${label} (${shortcut})` : label}
        aria-label={label}
        onKeyDown={e => {
          onKeyDown?.(e)
          if (e.defaultPrevented || e.key !== 'Enter') return
          // A browser turns Enter into a click on a button; a synthetic key
          // event does not. Take the key and cancel the native twin, so a real
          // press still activates exactly once.
          e.preventDefault()
          e.currentTarget.click()
        }}
      >
        <Icon src={icon} />
      </button>
    )
  },
)

// Read from the key registry so the tip cannot name a key the dispatcher does
// not bind. The part and assembly scopes bind view_home to the same key, so
// the part lookup is also the assembly key.
const HOME_KEY = shortcutFor('part', 'view_home')?.toUpperCase()

interface GizmoFrameProps {
  // Frames the content in the current view direction. The canvas no longer has
  // a Home region: this is the only Home control.
  onHome: () => void
  // The page's own buttons (SectionCornerButton and ViewOptionsButton in both
  // editors). The HUD passes them through instead of stacking them above the cube.
  viewOptions?: ReactNode
  children: ReactNode
}

/**
 * The cube canvas and the buttons beside it. The frame is the positioning
 * context for the corner row, which sits at the height of the top orbit arrow
 * and to its right: the page and assembly viewports both mount this, so the
 * corner order and the shared style live in one place.
 */
export function GizmoFrame({ onHome, viewOptions, children }: GizmoFrameProps) {
  // A press on the buttons belongs to the buttons: the pane beneath them opens
  // a rubber band and a click gesture from any press that bubbles.
  const stop = (e: SyntheticEvent) => { e.stopPropagation() }
  return (
    <div className="gizmo-frame">
      {children}
      <div className="gizmo-corner" onPointerDown={stop} onPointerUp={stop} onClick={stop}>
        <GizmoCornerButton label="Home" icon={homeIcon} shortcut={HOME_KEY} onClick={onHome} />
        {viewOptions}
      </div>
    </div>
  )
}
