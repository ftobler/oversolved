import { useState, type ReactNode } from 'react'
import { useCommandRegistry, useCommandRevision } from '@/contexts/CommandRegistryContext'
import { useEditorModeStore } from '@/stores/editorModeStore'
import AppHeader from '@/components/layout/AppHeader'
import { Icon } from '@/components/shared/Icon'
import Breadcrumb from '@/components/layout/Breadcrumb'
import SaveButton from '@/components/layout/SaveButton'
import { PanelsToggle } from '@/components/layout/PanelsToggle'
import drawingIcon from '@/assets/icons/drawing.svg'
import drawingBaseViewIcon from '@/assets/icons/drawing-base-view.svg'
import drawingProjectedViewIcon from '@/assets/icons/drawing-projected-view.svg'
import drawingDetailViewIcon from '@/assets/icons/drawing-detail-view.svg'
import drawingSectionViewIcon from '@/assets/icons/drawing-section-view.svg'
import drawingLocalCutIcon from '@/assets/icons/drawing-local-cut.svg'
import drawingNoteIcon from '@/assets/icons/drawing-note.svg'
import drawingTextIcon from '@/assets/icons/drawing-text.svg'
import drawingDimensionIcon from '@/assets/icons/drawing-dimension.svg'
import drawingCentreMarkIcon from '@/assets/icons/drawing-centre-mark.svg'
import exportIcon from '@/assets/icons/icon-download.svg'
import fitIcon from '@/assets/icons/viewport-reset.svg'

export interface DrawingToolbarProps {
  docName: string | null
  onRename: (name: string) => Promise<boolean>
  handleSave: () => boolean | Promise<boolean>
  handleClone: () => void
  undoLabel?: string
  redoLabel?: string
  rightContent?: ReactNode
}

/**
 * The drawing editor's titlebar: the shared shell and file actions only. The
 * placement and view tools live in DrawingToolRow, the second band under the
 * header, as in the part and assembly editors. Undo/redo mirror the engine's
 * history, gated on the drawing editor being the active one exactly as the
 * assembly toolbar is.
 */
export default function DrawingToolbar({
  docName,
  onRename,
  handleSave,
  handleClone,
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
    </AppHeader>
  )
}

export interface DrawingToolRowProps {
  panelsOpen: boolean
  onTogglePanels: () => void
  onAddSheet: () => void
  onBaseView: () => void
  onProjectedView: () => void
  onSectionView: () => void
  onDetailView: () => void
  onLocalCut: () => void
  onNote: () => void
  onText: () => void
  onDimension: () => void
  onCentreMark: () => void
  onExportSvg: () => void
  onFit: () => void
  canProject: boolean
  canSection: boolean
  canDetail: boolean
  canLocalCut: boolean
  canNote: boolean
  canDimension: boolean
  canCentreMark: boolean
}

/**
 * The second chrome row under the drawing header, matching the part and
 * assembly tool bands: the phone panels toggle first, then the placement
 * gestures and the view actions.
 */
export function DrawingToolRow({
  panelsOpen,
  onTogglePanels,
  onAddSheet,
  onBaseView,
  onProjectedView,
  onSectionView,
  onDetailView,
  onLocalCut,
  onNote,
  onText,
  onDimension,
  onCentreMark,
  onExportSvg,
  onFit,
  canProject,
  canSection,
  canDetail,
  canLocalCut,
  canNote,
  canDimension,
  canCentreMark,
}: DrawingToolRowProps) {
  return (
    <div className="editor-toolbar">
      <PanelsToggle open={panelsOpen} onToggle={onTogglePanels} />
      <button className="editor-btn" aria-label="Add Sheet" title="Add Sheet" onClick={onAddSheet}>
        <Icon src={drawingIcon} />
      </button>
      <button className="editor-btn" aria-label="Base View" title="Base View" onClick={onBaseView}>
        <Icon src={drawingBaseViewIcon} />
      </button>
      <button
        className="editor-btn"
        aria-label="Projected View"
        title="Projected View (P)"
        onClick={onProjectedView}
        disabled={!canProject}
      >
        <Icon src={drawingProjectedViewIcon} />
      </button>
      <button
        className="editor-btn"
        aria-label="Section View"
        title="Section View (S)"
        onClick={onSectionView}
        disabled={!canSection}
      >
        <Icon src={drawingSectionViewIcon} />
      </button>
      <button
        className="editor-btn"
        aria-label="Detail View"
        title="Detail View (Z)"
        onClick={onDetailView}
        disabled={!canDetail}
      >
        <Icon src={drawingDetailViewIcon} />
      </button>
      <button
        className="editor-btn"
        aria-label="Local Cut"
        title="Local Cut (L)"
        onClick={onLocalCut}
        disabled={!canLocalCut}
      >
        <Icon src={drawingLocalCutIcon} />
      </button>
      <button
        className="editor-btn"
        aria-label="Note"
        title="Note (N)"
        onClick={onNote}
        disabled={!canNote}
      >
        <Icon src={drawingNoteIcon} />
      </button>
      <button
        className="editor-btn"
        aria-label="Text"
        title="Text (T)"
        onClick={onText}
        disabled={!canNote}
      >
        <Icon src={drawingTextIcon} />
      </button>
      <button
        className="editor-btn"
        aria-label="Dimension"
        title="Dimension (D)"
        onClick={onDimension}
        disabled={!canDimension}
      >
        <Icon src={drawingDimensionIcon} />
      </button>
      <button
        className="editor-btn"
        aria-label="Centre mark"
        title="Centre mark (C)"
        onClick={onCentreMark}
        disabled={!canCentreMark}
      >
        <Icon src={drawingCentreMarkIcon} />
      </button>
      <div className="toolbar-group-gap" />
      <button className="editor-btn" aria-label="Export" title="Export" onClick={onExportSvg}>
        <Icon src={exportIcon} />
      </button>
      <button className="editor-btn" aria-label="Fit sheet" title="Fit sheet (F)" onClick={onFit}>
        <Icon src={fitIcon} />
      </button>
    </div>
  )
}
