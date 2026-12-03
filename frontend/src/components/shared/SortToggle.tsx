import type { WorkspaceSort } from '@/adapters/preferences'
import './SortToggle.css'

// The two orders a list of tiles or entries can be shown in: newest change
// first, or the user's own drag order. The preference's own type, so a page
// passes its stored value straight through.
type SortMode = WorkspaceSort

interface SortOption {
  mode: SortMode
  label: string
  icon: string
}

const OPTIONS: readonly SortOption[] = [
  { mode: 'date', label: 'Date', icon: 'schedule' },
  { mode: 'custom', label: 'Custom', icon: 'drag_indicator' },
]

interface SortToggleProps {
  value: SortMode
  onChange: (mode: SortMode) => void
  // The group's accessible name, e.g. "Workspace order".
  label: string
  // Per-mode tooltips, so each page can say what its drag order moves.
  titles: Record<SortMode, string>
}

/**
 * A two-position switch between date and custom order: a pill track with a
 * thumb that slides under the active icon, like a settings toggle. Each
 * position is a real button carrying its mode's name and `aria-pressed`, so
 * it reads as two choices to assistive tech and stays clickable on either
 * icon, not only by dragging the thumb.
 */
export function SortToggle({ value, onChange, label, titles }: SortToggleProps) {
  return (
    <div className="sort-toggle" role="group" aria-label={label} data-mode={value}>
      <span className="sort-toggle-thumb" aria-hidden="true" />
      {OPTIONS.map(option => (
        <button
          key={option.mode}
          type="button"
          className={`sort-toggle-option${value === option.mode ? ' active' : ''}`}
          aria-label={option.label}
          aria-pressed={value === option.mode}
          title={titles[option.mode]}
          onClick={() => { if (value !== option.mode) onChange(option.mode) }}
        >
          <span className="material-icons" aria-hidden="true">{option.icon}</span>
        </button>
      ))}
    </div>
  )
}
