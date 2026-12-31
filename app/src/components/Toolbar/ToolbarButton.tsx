import type { AriaAttributes, Ref } from 'react'
import { domHandleProps } from '@/picking'
import { Icon } from '@/components/shared/Icon'

interface ToolbarButtonProps {
  title: string
  onClick: () => void
  active?: boolean
  icon: string
  disabled?: boolean
  // Stable scene-probe handle id, e.g. `toolbar:set_tool_line`.
  handle?: string
  // Omit the DOM title while a surface anchored here is open, so the hover
  // layer cannot paint a second chip over it. The accessible name stays.
  suppressTip?: boolean
  // React 19 ref-as-prop, forwarded to the button for placement and focus.
  ref?: Ref<HTMLButtonElement>
  'aria-haspopup'?: AriaAttributes['aria-haspopup']
  'aria-expanded'?: AriaAttributes['aria-expanded']
}

export default function ToolbarButton({
  title, onClick, active, icon, disabled, handle, suppressTip = false, ref, 'aria-haspopup': ariaHasPopup, 'aria-expanded': ariaExpanded,
}: ToolbarButtonProps) {
  return (
    <button
      ref={ref}
      className={`editor-btn ${active ? 'active' : ''}`}
      title={suppressTip ? undefined : title}
      // Tells TooltipLayer not to stash or restore a title on this anchor,
      // even if it was already holding one when suppression arrived.
      data-tip-suppressed={suppressTip ? '' : undefined}
      aria-haspopup={ariaHasPopup}
      aria-expanded={ariaExpanded}
      onClick={onClick}
      disabled={disabled}
      {...domHandleProps(handle)}
    >
      <Icon src={icon} label={title} />
    </button>
  )
}
