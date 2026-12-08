import './Switch.css'

interface SwitchProps {
  checked: boolean
  onChange: (next: boolean) => void
  // The accessible name. The visible label sits beside the switch in its row
  // (or wraps it), so the switch names itself the way a field input does.
  label: string
  disabled?: boolean
  title?: string
}

/**
 * The on/off switch for a binary property that takes effect straight away
 * (the Lit study's Switch, design/ui-style-lit/components/Switch): a grey knob
 * over a track that turns accent when on. Lists of items to choose, and
 * options confirmed later with a button, stay checkboxes.
 */
export function Switch({ checked, onChange, label, disabled = false, title }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      className="switch"
      aria-checked={checked}
      aria-label={label}
      title={title}
      disabled={disabled}
      onClick={(e) => {
        // The flip is the whole action: a panel or row behind the switch that
        // reacts to clicks (selecting, arming a pick) must not see it.
        e.stopPropagation()
        onChange(!checked)
      }}
    >
      <span className="switch-knob" />
    </button>
  )
}
