import reverseIcon from '@/assets/icons/direction-reverse.svg'
import { Icon } from '@/components/shared/Icon'

/** The reverse-direction toggle a length box carries in its `UnitBox` action
 *  slot. `label` names the box when a group has several. */
export function ReverseButton({ label = 'Reverse direction', reversed, disabled, onClick }: {
  label?: string
  reversed: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      className="field-action-btn"
      aria-label={label}
      aria-pressed={reversed}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon src={reverseIcon} />
    </button>
  )
}
