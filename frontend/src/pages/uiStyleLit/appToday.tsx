// The app's current look for each study component, drawn with the app's own
// class names and stylesheets on hand-written markup. The live components need
// a document and its stores; their classes are what the study is reconciled
// against, so reproducing the markup the components emit is enough to compare.
// Each export is named after the study's component folder (appTodayIndex.ts).
import '@/components/layout/Glass.css'
import '@/components/layout/CardHeader.css'
import '@/components/shared/buttons.css'
import '@/components/shared/SortToggle.css'
import '@/components/dialogs/RightClickMenu.css'
import '@/components/layout/AppHeader.css'
import '@/pages/Part.css'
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
import editIcon from '@/assets/icons/context-edit.svg'
import deleteIcon from '@/assets/icons/context-delete.svg'
import hideIcon from '@/assets/icons/context-hide.svg'
import exitIcon from '@/assets/icons/context-exit.svg'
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
      <button type="button" className="feature-ok-btn" aria-label="Commit"><img src={okIcon} alt="" /></button>
      <button type="button" className="feature-cancel-btn" aria-label="Discard"><img src={cancelIcon} alt="" /></button>
      <button type="button" className="feature-rename-btn" aria-label="Rename"><img src={renameIcon} alt="" /></button>
      <span className="dl-sep" />
      <button type="button" className="editor-btn" aria-label="Select"><img src={selectIcon} alt="" /></button>
      <button type="button" className="editor-btn active" aria-label="Line"><img src={lineIcon} alt="" /></button>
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

export function Select() {
  return (
    <div className="glass-panel dl-panel">
      <div className="feature-field-row">
        <span className="feature-field-label">Termination</span>
        <select className="feature-field-select" defaultValue="blind">
          <option value="blind">Blind</option>
          <option value="through">Through all</option>
        </select>
      </div>
    </div>
  )
}

export function Segmented() {
  return (
    <div className="dl-col">
      <div className="mode-selector dl-fit">
        <button type="button" className="mode-btn"><img src={partIcon} alt="Part" /></button>
        <button type="button" className="mode-btn active"><img src={sketchIcon} alt="Sketch" /></button>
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

function featureRow(icon: string, name: string, cls: string, nameCls = '') {
  return (
    <li className={`feature-item ${cls}`}>
      <div className="feature-item-title">
        <img className="feature-icon" src={icon} alt="" />
        <span className={`feature-name ${nameCls}`}>{name}</span>
        <div className="feature-item-actions">
          <button type="button" className="feature-visibility-btn"><img src={cls.includes('invisible') ? eyeOffIcon : eyeIcon} alt="" /></button>
          <button type="button" className="feature-context-btn"><img src={dotsIcon} alt="" /></button>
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
        {featureRow(shellIcon, 'shell 1 (editing, error)', 'editing', 'feature-name-error')}
        {featureRow(filletIcon, 'fillet 1 (warning)', '', 'feature-name-warning')}
        {featureRow(sketchIcon, 'sketch 2 (hidden)', 'invisible')}
        <li className="rollback-bar" />
        {featureRow(extrudeIcon, 'extrude 2 (rolled back)', 'rolled-back')}
      </ul>
    </div>
  )
}

export function PickChip() {
  return (
    <div className="glass-panel dl-panel">
      <div className="feature-field-row feature-field-row--stacked">
        <div className="feature-field-label-row"><span className="feature-field-label">Faces</span></div>
        <div className="feature-pick-chip picking">
          <div className="feature-pick-chip-item"><span className="feature-pick-chip-item-text">face 12</span><button type="button" className="feature-pick-chip-item-remove">×</button></div>
          <div className="feature-pick-chip-item unresolved"><span className="feature-pick-chip-item-text">face 7</span><button type="button" className="feature-pick-chip-item-remove">×</button></div>
          <div className="feature-pick-chip-item failed"><span className="feature-pick-chip-item-text">face 3</span><button type="button" className="feature-pick-chip-item-remove">×</button></div>
        </div>
      </div>
      <div className="feature-field-row feature-field-row--stacked">
        <div className="feature-field-label-row"><span className="feature-field-label">Profile</span></div>
        <div className="feature-pick-chip empty"><span className="feature-pick-chip-empty-text">Pick a face</span></div>
      </div>
    </div>
  )
}

export function EditPanel() {
  return (
    <div className="glass-panel feature-edit-panel dl-panel-raw">
      <div className="card-header">
        <img className="feature-icon" src={extrudeIcon} alt="" />
        <span className="card-header-title">extrude 1</span>
        <button type="button" className="feature-ok-btn"><img src={okIcon} alt="" /></button>
        <button type="button" className="feature-cancel-btn"><img src={cancelIcon} alt="" /></button>
      </div>
      <div className="feature-edit-panel-body">
        <Field />
      </div>
    </div>
  )
}

export function StatusMessage() {
  return (
    <div className="dl-col">
      <div className="glass-panel feature-status-panel dl-panel-raw">
        <img className="feature-status-icon" src={warnIcon} alt="" />
        <div className="feature-status-content">
          <span className="status-message status-message--warning">Sketch is underconstrained (3 dof).</span>
        </div>
      </div>
      <div className="glass-panel feature-status-panel dl-panel-raw">
        <img className="feature-status-icon" src={errorIcon} alt="" />
        <div className="feature-status-content">
          <span className="status-message status-message--error">Corner round does not fit at 13 mm.</span>
        </div>
      </div>
    </div>
  )
}

export function Menu() {
  const item = (icon: string, label: string, extra = '', disabled = false) => (
    <button type="button" className={`right-click-menu-item ${extra}`} disabled={disabled}>
      <img className="right-click-menu-icon" src={icon} alt="" />{label}
    </button>
  )
  return (
    <div className="right-click-menu dl-static">
      {item(editIcon, 'Edit')}
      {item(hideIcon, 'Hide')}
      {item(deleteIcon, 'Delete')}
      {item(deleteIcon, 'Delete body', '', true)}
      {item(exitIcon, 'Exit sketch', 'right-click-menu-item--exit')}
    </div>
  )
}

export function Toolbar() {
  return (
    <div className="editor-toolbar">
      <button type="button" className="toolbar-btn"><img src={menuIcon} alt="" /></button>
      <div className="mode-selector">
        <button type="button" className="mode-btn"><img src={partIcon} alt="" /></button>
        <button type="button" className="mode-btn active"><img src={sketchIcon} alt="" /></button>
      </div>
      <div className="toolbar-separator" />
      <button type="button" className="editor-btn"><img src={selectIcon} alt="" /></button>
      <button type="button" className="editor-btn active"><img src={lineIcon} alt="" /></button>
      <button type="button" className="editor-btn"><img src={rectIcon} alt="" /></button>
      <button type="button" className="editor-btn"><img src={circleIcon} alt="" /></button>
    </div>
  )
}
