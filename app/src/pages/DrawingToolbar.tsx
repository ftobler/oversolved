import { useState, type ReactNode } from 'react'
import { useCommandRegistry, useCommandRevision } from '@/contexts/CommandRegistryContext'
import { useEditorModeStore } from '@/stores/editorModeStore'
import AppHeader from '@/components/layout/AppHeader'
import { Icon } from '@/components/shared/Icon'
import Breadcrumb from '@/components/layout/Breadcrumb'
import SaveButton from '@/components/layout/SaveButton'
import drawingBaseViewIcon from '@/assets/icons/drawing-base-view.svg'
import drawingProjectedViewIcon from '@/assets/icons/drawing-projected-view.svg'
import drawingNoteIcon from '@/assets/icons/drawing-note.svg'
import exportIcon from '@/assets/icons/icon-download.svg'
import fitIcon from '@/assets/icons/viewport-reset.svg'

export interface DrawingToolbarProps {
  docName: string | null
  onRename: (name: string) => Promise<boolean>
  handleSave: () => boolean | Promise<boolean>
  handleClone: () => void
  onBaseView: () => void
  onProjectedView: () => void
  onNote: () => void
  onDimension: () => void
  onExportSvg: () => void
  onFit: () => void
  canProject: boolean
  canNote: boolean
  canDimension: boolean
  undoLabel?: string
  redoLabel?: string
  rightContent?: ReactNode
}

/**
 * The drawing editor's titlebar: the shared shell and file actions, then the
 * three placement gestures (base view, projected view, note) and the two view
 * actions (export, fit). Undo/redo mirror the engine's history, gated on the
 * drawing editor being the active one exactly as the assembly toolbar is.
 */
export default function DrawingToolbar({
  docName,
  onRename,
  handleSave,
  handleClone,
  onBaseView,
  onProjectedView,
  onNote,
  onDimension,
  onExportSvg,
  onFit,
  canProject,
  canNote,
  canDimension,
  undoLabel,
  redoLabel,
  rightContent,
}: DrawingToolbarProps) {
  const registry = useCommandRegistry()
  // The specs register from an effect, so re-run the undo/redo verdicts when
  // that table arrives instead of keeping the first render's unknown-command
  // answer.
  useCommandRevision(registry)
  const ownsDocument = useEditorModeStore(s => s.activeEditor) === 'drawing'
  const [undoHover, setUndoHover] = useState(false)
  const [redoHover, setRedoHover] = useState(false)
  const undoDisabled = !ownsDocument || registry.enabled('undo') !== true
  const redoDisabled = !ownsDocument || registry.enabled('redo') !== true

  return (
    <AppHeader hasFileActions rightContent={rightContent} breadcrumb={<Breadcrumb docName={docName} fallbackName="Untitled Drawing" onRename={onRename} />}>
      <div className="undo-redo-btn-group">
        <button
          className="toolbar-btn"
          aria-label="Undo"
          onClick={() => { if (ownsDocument) registry.execute('undo') }}
          disabled={undoDisabled}
          onMouseEnter={() => setUndoHover(true)}
          onMouseLeave={() => setUndoHover(false)}
        >
          <span className="material-icons-outlined">undo</span>
        </button>
        {undoHover && undoLabel && (
          <div className="undo-redo-tooltip undo-tooltip">
            <div className="undo-redo-tooltip-header">Undo Ctrl+Z</div>
            <div className="undo-redo-tooltip-item">{undoLabel}</div>
          </div>
        )}
        <button
          className="toolbar-btn"
          aria-label="Redo"
          onClick={() => { if (ownsDocument) registry.execute('redo') }}
          disabled={redoDisabled}
          onMouseEnter={() => setRedoHover(true)}
          onMouseLeave={() => setRedoHover(false)}
        >
          <span className="material-icons-outlined">redo</span>
        </button>
        {redoHover && redoLabel && (
          <div className="undo-redo-tooltip redo-tooltip">
            <div className="undo-redo-tooltip-header">Redo Ctrl+Shift+Z</div>
            <div className="undo-redo-tooltip-item">{redoLabel}</div>
          </div>
        )}
      </div>
      <SaveButton save={handleSave} />
      <button className="toolbar-btn" aria-label="Clone document" title="Clone document" onClick={handleClone}>
        <span className="material-icons-outlined">file_copy</span>
      </button>
      <div className="toolbar-group-gap" />
      <button className="toolbar-btn" aria-label="Base View" title="Base View" onClick={onBaseView}>
        <Icon src={drawingBaseViewIcon} />
      </button>
      <button
        className="toolbar-btn"
        aria-label="Projected View"
        title="Projected View (P)"
        onClick={onProjectedView}
        disabled={!canProject}
      >
        <Icon src={drawingProjectedViewIcon} />
      </button>
      <button
        className="toolbar-btn"
        aria-label="Note"
        title="Note (N)"
        onClick={onNote}
        disabled={!canNote}
      >
        <Icon src={drawingNoteIcon} />
      </button>
      <button
        className="toolbar-btn"
        aria-label="Dimension"
        title="Dimension (D)"
        onClick={onDimension}
        disabled={!canDimension}
      >
        <Icon src={drawingNoteIcon} />
      </button>
      <div className="toolbar-group-gap" />
      <button className="toolbar-btn" aria-label="Export" title="Export" onClick={onExportSvg}>
        <Icon src={exportIcon} />
      </button>
      <button className="toolbar-btn" aria-label="Fit sheet" title="Fit sheet (F)" onClick={onFit}>
        <Icon src={fitIcon} />
      </button>
    </AppHeader>
  )
}
