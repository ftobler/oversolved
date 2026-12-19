// The app's current look for each study component, drawn with the app's own
// class names and stylesheets on hand-written markup. The live components need
// a document and its stores; their classes are what the study is reconciled
// against, so reproducing the markup the components emit is enough to compare.
// Each export is named after the study's component folder (appTodayIndex.ts).
import '@/components/layout/Glass.css'
import '@/components/layout/CardHeader.css'
import '@/components/shared/buttons.css'
import '@/components/shared/SortToggle.css'
import '@/components/dialogs/TileMenu.css'
import '@/components/layout/AppHeader.css'
import '@/pages/Part.css'
import '@/components/shared/StatusPanel.css'
import '@/components/sketch/PickChip.css'
import { useState, type CSSProperties } from 'react'
import { Icon } from '@/components/shared/Icon'
import { SelectMenu } from '@/components/shared/SelectMenu'
import { RowIcon } from '@/components/layout/RowIcon'
import PartColorPopover from '@/pages/PartColorPopover'
import type { StatusLevel } from '@/utils/core/statusMark'
import okIcon from '@/assets/icons/dialog-ok.svg'
import cancelIcon from '@/assets/icons/dialog-cancel.svg'
import renameIcon from '@/assets/icons/rename.svg'
import extrudeIcon from '@/assets/icons/feature-extrude.svg'
import sketchIcon from '@/assets/icons/feature-sketch.svg'
import partIcon from '@/assets/icons/feature-part.svg'
import filletIcon from '@/assets/icons/feature-fillet.svg'
import shellIcon from '@/assets/icons/feature-shell.svg'
import planeIcon from '@/assets/icons/feature-plane.svg'
import eyeIcon from '@/assets/icons/icon-eye.svg'
import eyeOffIcon from '@/assets/icons/icon-eye-off.svg'
import dotsIcon from '@/assets/icons/dots.svg'
import unsuppressIcon from '@/assets/icons/context-unsuppress.svg'
import deleteIcon from '@/assets/icons/context-delete.svg'
import hideIcon from '@/assets/icons/icon-eye-off.svg'
import cameraIcon from '@/assets/icons/context-camera.svg'
import rebuildIcon from '@/assets/icons/context-rebuild.svg'
import suppressIcon from '@/assets/icons/context-suppress.svg'
import warnIcon from '@/assets/icons/status-warning.svg'
import errorIcon from '@/assets/icons/status-error.svg'
import selectIcon from '@/assets/icons/toolbar-select.svg'
import lineIcon from '@/assets/icons/toolbar-line.svg'
import circleIcon from '@/assets/icons/toolbar-circle.svg'
import rectIcon from '@/assets/icons/toolbar-rectangle.svg'
import menuIcon from '@/assets/icons/toolbar-menu.svg'

export function Button() {
  return (
    <div className="dl-row">
      <button type="button" className="btn btn-primary">Restore changes</button>
      <button type="button" className="btn btn-secondary">Discard changes</button>
      <button type="button" className="btn btn-primary" disabled>Insert</button>
    </div>
  )
}

export function IconButton() {
  return (
    <div className="dl-row">
      <button type="button" className="feature-ok-btn" aria-label="Commit"><Icon src={okIcon} /></button>
      <button type="button" className="feature-cancel-btn" aria-label="Discard"><Icon src={cancelIcon} /></button>
      <button type="button" className="feature-rename-btn" aria-label="Rename"><Icon src={renameIcon} /></button>
      <span className="dl-sep" />
      <button type="button" className="editor-btn" aria-label="Select"><Icon src={selectIcon} /></button>
      <button type="button" className="editor-btn active" aria-label="Line"><Icon src={lineIcon} /></button>
    </div>
  )
}

export function Field() {
  return (
    <div className="glass-panel dl-panel">
      <div className="feature-field-row">
        <span className="feature-field-label">Distance</span>
        <span className="field-unit-box field-unit-box--grow field-unit-box--with-unit">
          <input className="feature-field-input" defaultValue="10" />
          <span className="field-unit">mm</span>
        </span>
      </div>
      <div className="feature-field-row">
        <span className="feature-field-label">Angle</span>
        <span className="field-unit-box field-unit-box--grow field-unit-box--with-unit">
          <input className="feature-field-input feature-field-input--error" defaultValue="-5" />
          <span className="field-unit">deg</span>
        </span>
        <span className="status-message status-message--error">Angle must be positive.</span>
      </div>
    </div>
  )
}

// The app's Termination field, live: the study compares the real component,
// not a copy of its markup.
const TERMINATION_OPTIONS = [
  { value: 'blind', label: 'Blind' },
  { value: 'through', label: 'Through all' },
]

function TerminationField() {
  const [value, setValue] = useState('blind')
  return (
    <div className="feature-field-row">
      <span className="feature-field-label">Termination</span>
      <SelectMenu
        label="Termination"
        value={value}
        options={TERMINATION_OPTIONS}
        onChange={setValue}
      />
    </div>
  )
}

export function Select() {
  return (
    <div className="glass-panel dl-panel">
      <TerminationField />
    </div>
  )
}

export function Segmented() {
  return (
    <div className="dl-col">
      <div className="mode-selector dl-fit" data-mode="feature">
        <span className="mode-thumb" />
        <button type="button" className="mode-btn"><Icon src={partIcon} label="Part" /></button>
        <button type="button" className="mode-btn active"><Icon src={sketchIcon} label="Sketch" /></button>
      </div>
      <div className="glass-panel dl-panel">
        <div className="feature-field-tabs">
          <button type="button" className="feature-field-tab active">Union</button>
          <button type="button" className="feature-field-tab">Subtract</button>
          <button type="button" className="feature-field-tab">Intersect</button>
        </div>
      </div>
      <div className="sort-toggle" data-mode="custom">
        <span className="sort-toggle-thumb" />
        <button type="button" className="sort-toggle-option"><span className="material-icons">sort_by_alpha</span></button>
        <button type="button" className="sort-toggle-option active"><span className="material-icons">drag_indicator</span></button>
      </div>
    </div>
  )
}

function featureRow(icon: string, name: string, cls: string, state: StatusLevel | 'suppressed' | null = null) {
  // A suppressed row trades its eye for unsuppress, as FeatureItemActions does.
  const suppressed = state === 'suppressed'
  return (
    <li className={`feature-item ${cls}`}>
      <div className="feature-item-title">
        <RowIcon level={suppressed ? null : state}><Icon className="feature-icon" src={icon} /></RowIcon>
        <span className={`feature-name${suppressed ? ' feature-name-suppressed' : ''}`}>{name}</span>
        <div className="feature-item-actions">
          {suppressed
            ? <button type="button" className="feature-unsuppress-btn"><Icon src={unsuppressIcon} /></button>
            : <button type="button" className="feature-visibility-btn"><Icon src={cls.includes('invisible') ? eyeOffIcon : eyeIcon} /></button>}
          <button type="button" className="feature-context-btn"><Icon src={dotsIcon} /></button>
        </div>
      </div>
    </li>
  )
}

export function FeatureRow() {
  return (
    <div className="glass-panel dl-tree document-panel">
      <div className="sidebar-header">Features</div>
      <ul className="features-list">
        {featureRow(planeIcon, 'Front (rest)', '')}
        {featureRow(sketchIcon, 'sketch 1 (related)', 'related')}
        {featureRow(extrudeIcon, 'extrude 1 (selected)', 'selected')}
        {featureRow(shellIcon, 'shell 1 (editing, error)', 'editing', 'error')}
        {featureRow(filletIcon, 'fillet 1 (warning)', '', 'warning')}
        {featureRow(sketchIcon, 'sketch 2 (hidden)', 'invisible')}
        {featureRow(filletIcon, 'fillet 2 (suppressed)', '', 'suppressed')}
        <li className="rollback-bar" />
        {featureRow(extrudeIcon, 'extrude 2 (rolled back)', 'rolled-back')}
      </ul>
    </div>
  )
}

// One chip as components/sketch/PickChip.tsx emits it: drag handle, optional
// base tag, label, remove X.
function pickChipItem(label: string, state = '', tag?: string) {
  return (
    <div className={`feature-pick-chip-item ${state}`}>
      <span className="feature-pick-chip-item-drag"><Icon src={menuIcon} /></span>
      {tag !== undefined && <span className="feature-pick-chip-item-tag">{tag}</span>}
      <span className="feature-pick-chip-item-text">{label}</span>
      <button type="button" className="feature-pick-chip-item-remove" title="Remove"><Icon src={cancelIcon} /></button>
    </div>
  )
}

export function PickChip() {
  return (
    <div className="glass-panel dl-panel">
      <div className="feature-field-row feature-field-row--stacked">
        <div className="feature-field-label-row">
          <span className="feature-field-label">Faces</span>
          <button type="button" className="feature-pick-clear" title="Clear all"><Icon src={cancelIcon} /></button>
        </div>
        <div className="feature-pick-chip picking">
          {pickChipItem('face 12')}
          {pickChipItem('face 7', 'unresolved')}
          {pickChipItem('face 3', 'failed')}
          {pickChipItem('face 2', 'inactive')}
        </div>
      </div>
      <div className="feature-field-row feature-field-row--stacked">
        <div className="feature-field-label-row"><span className="feature-field-label">Parts to join</span></div>
        <div className="feature-pick-chip">
          {pickChipItem('body 1', '', 'Base')}
          {pickChipItem('body 2', 'drop-target-bottom')}
          {pickChipItem('body 3', 'dragging')}
        </div>
      </div>
      <div className="feature-field-row feature-field-row--stacked">
        <div className="feature-field-label-row"><span className="feature-field-label">Profile</span></div>
        <div className="feature-pick-chip empty"><span className="feature-pick-chip-empty-text">Pick a face</span></div>
      </div>
    </div>
  )
}

function statusCard(level: 'warning' | 'error', message: string) {
  return (
    <div className={`glass-panel feature-status-panel feature-status-panel--${level} dl-panel-raw`}>
      <Icon className={`feature-status-icon feature-status-icon--${level}`} src={level === 'error' ? errorIcon : warnIcon} />
      <div className="feature-status-content">
        <span className={`status-message status-message--${level}`}>{message}</span>
      </div>
    </div>
  )
}

// The right column's stack, so the status card docks under the panel as it
// does in the editor.
export function EditPanel() {
  return (
    <div className="right-overlay-stack">
      <div className="glass-panel feature-edit-panel dl-panel-raw">
        <div className="card-header">
          <Icon className="feature-icon" src={extrudeIcon} />
          <span className="card-header-title">extrude 1</span>
          <button type="button" className="feature-rename-btn"><Icon src={renameIcon} /></button>
          <button type="button" className="feature-ok-btn"><Icon src={okIcon} /></button>
          <button type="button" className="feature-cancel-btn"><Icon src={cancelIcon} /></button>
        </div>
        <div className="feature-edit-panel-body">
          <TerminationField />
          <div className="feature-field-row">
            <span className="feature-field-label">Distance</span>
            <span className="field-unit-box field-unit-box--grow field-unit-box--with-unit">
              <input className="feature-field-input" defaultValue="97.52" />
              <span className="field-unit">mm</span>
            </span>
          </div>
          <div className="feature-field-tabs">
            <button type="button" className="feature-field-tab">New</button>
            <button type="button" className="feature-field-tab active">Cut</button>
            <button type="button" className="feature-field-tab">Join</button>
          </div>
        </div>
      </div>
      {statusCard('warning', 'Underconstrained: 5 degrees of freedom. Free: circle 1, line 1.')}
    </div>
  )
}

// The live Part Color popover (it needs only the editor store, which has no
// style for this id), held in a box: the transform makes the box the containing
// block of the popover's fixed position.
export function ColorControls() {
  const noop = () => {}
  return (
    <div style={{ position: 'relative', height: 460, transform: 'translateZ(0)' }}>
      <PartColorPopover
        popover={{ partId: 'gallery', position: [0, 230] }}
        onColorSet={noop}
        onTransparencySet={noop}
        onMetalnessSet={noop}
        onRoughnessSet={noop}
        onTransmissionSet={noop}
        onFinishSet={noop}
        onCancel={noop}
        onApply={noop}
      />
    </div>
  )
}

export function StatusMessage() {
  return (
    <div className="dl-col">
      {statusCard('warning', 'Sketch is underconstrained (3 dof).')}
      {statusCard('error', 'Corner round does not fit at 13 mm.')}
    </div>
  )
}

// A feature row's board, with Rename's hover label held open (the gallery has
// no pointer on it).
export function TileMenu() {
  const tile = (icon: string, label: string, opts: { danger?: boolean; disabled?: boolean; tip?: boolean } = {}) => (
    <button
      type="button"
      className={opts.danger ? 'tile-menu-tile tile-menu-tile--danger' : 'tile-menu-tile'}
      disabled={opts.disabled}
      aria-label={label}
    >
      <Icon src={icon} />
      <span className="tile-menu-tip" style={opts.tip ? { visibility: 'visible' } : undefined}>{label}</span>
    </button>
  )
  return (
    <div className="tile-menu dl-static" style={{ '--tile-columns': 4 } as CSSProperties}>
      {tile(sketchIcon, 'New Sketch', { disabled: true })}
      {tile(cameraIcon, 'Normal to', { disabled: true })}
      {tile(rebuildIcon, 'Rebuild')}
      {tile(hideIcon, 'Hide')}
      {tile(suppressIcon, 'Suppress')}
      {tile(renameIcon, 'Rename', { tip: true })}
      {tile(deleteIcon, 'Delete', { danger: true })}
    </div>
  )
}

export function Toolbar() {
  return (
    <div className="editor-toolbar">
      <button type="button" className="toolbar-btn"><Icon src={menuIcon} /></button>
      <div className="mode-selector" data-mode="feature">
        <span className="mode-thumb" />
        <button type="button" className="mode-btn"><Icon src={partIcon} /></button>
        <button type="button" className="mode-btn active"><Icon src={sketchIcon} /></button>
      </div>
      <div className="toolbar-group-gap" />
      <button type="button" className="editor-btn"><Icon src={selectIcon} /></button>
      <button type="button" className="editor-btn active"><Icon src={lineIcon} /></button>
      <button type="button" className="editor-btn"><Icon src={rectIcon} /></button>
      <button type="button" className="editor-btn"><Icon src={circleIcon} /></button>
    </div>
  )
}
