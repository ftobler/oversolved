import { useState, type ReactNode } from 'react'
import Viewport, { type ViewportHandle } from '@/components/Viewport'
import EditorErrorBoundary from '@/components/misc/EditorErrorBoundary'
import SketchToolbar from '@/components/Toolbar/SketchToolbar'
import LoadingOverlay from '@/components/dialogs/LoadingOverlay'
import { PanelsToggle } from '@/components/layout/PanelsToggle'
import { ErrorBanner } from '@/components/shared/ErrorBanner'
import { DEFAULT_EXTRUDE_DISTANCE } from '@/utils/yamlMutations'
import type { ContextMenuSurface } from './buildContextMenu'

import featureExtrudeIcon from '@/assets/icons/feature-extrude.svg'
import featureRevolveIcon from '@/assets/icons/feature-revolve.svg'
import featureWrapIcon from '@/assets/icons/feature-wrap.svg'
import featureSweepIcon from '@/assets/icons/feature-sweep.svg'
import featureFilletIcon from '@/assets/icons/feature-fillet.svg'
import featureChamferIcon from '@/assets/icons/feature-chamfer.svg'
import featureShellIcon from '@/assets/icons/feature-shell.svg'
import featureMoveFaceIcon from '@/assets/icons/feature-move-face.svg'
import featureDeleteFaceIcon from '@/assets/icons/feature-delete-face.svg'
import featureBooleanIcon from '@/assets/icons/feature-boolean.svg'
import featureLinearPatternIcon from '@/assets/icons/feature-linear-pattern.svg'
import featureCircularPatternIcon from '@/assets/icons/feature-circular-pattern.svg'
import featureCurvePatternIcon from '@/assets/icons/feature-curve-pattern.svg'
import featureInstancePatternIcon from '@/assets/icons/feature-instance-pattern.svg'
import featureDeleteBodyIcon from '@/assets/icons/feature-delete-body.svg'
import featureHoleIcon from '@/assets/icons/feature-hole.svg'
import featureTransformIcon from '@/assets/icons/feature-transform.svg'
import featureMirrorIcon from '@/assets/icons/feature-mirror.svg'
import featureSplitIcon from '@/assets/icons/feature-split.svg'
import featureVariableIcon from '@/assets/icons/feature-variable.svg'
import featureHelixIcon from '@/assets/icons/feature-helix.svg'
import featureSheetMetalIcon from '@/assets/icons/feature-sheet-metal.svg'
import featureEdgeFlangeIcon from '@/assets/icons/feature-edge-flange.svg'
import featureSketchIcon from '@/assets/icons/feature-sketch.svg'
import featurePartIcon from '@/assets/icons/feature-part.svg'
import featureAddPlaneIcon from '@/assets/icons/feature-add-plane.svg'

interface PartEditorPanelProps {
  // The part editor's floating overlays: the features/parts navigator on the
  // left, the open feature editor and the bug report on the right
  // (FeatureEditPanel.tsx, bugReport/BugReportPanel.tsx). Both render inside
  // the viewport stage; the stage itself stays click-through between the
  // panels, so orbit and pick work through the gaps. The assembly editor does
  // not use these yet (phase 2).
  leftOverlay?: ReactNode
  rightOverlay?: ReactNode
  rightPanel?: ReactNode
  mode: 'sketch' | 'feature'
  setMode: (newMode: 'sketch' | 'feature') => void
  solveError: string | null
  setSolveError: (v: string | null) => void
  error: string | null
  setError: (v: string | null) => void
  // The autosave's journal-write failure, if any. A banner, not a blocker: the
  // doc is untouched in memory and the next debounce retries.
  autosaveError?: string | null
  onDismissAutosaveError?: () => void
  loading: boolean
  planeSelectionFeatureId: string | null
  handleAddFeature: (kind: string, extra?: Record<string, unknown>) => void
  handleAddSketch: () => void
  handleAddPlane: () => void
  // The sketch toolbar's DXF import; the page owns the picker and the write.
  handleImportDxf: () => void
  // True only while the open edit is a sketch, so a feature edit keeps the
  // import greyed out even when the page's mode still reads sketch.
  canImportDxf: boolean
  viewportRef: React.RefObject<ViewportHandle | null>
  handleRightClick: (pos: [number, number], targetId?: string, surface?: ContextMenuSurface, pickedSelectionId?: string) => void
  // Bottom-left in-viewport overlay (the measurement readout).
  viewportReadout?: ReactNode
  // The viewer options button, stacked above the orientation cube.
  viewportViewOptions?: ReactNode
}

export default function PartEditorPanel({
  leftOverlay,
  rightOverlay,
  rightPanel,
  mode, setMode,
  solveError, setSolveError,
  error, setError,
  autosaveError, onDismissAutosaveError,
  loading,
  planeSelectionFeatureId,
  handleAddFeature,
  handleAddSketch,
  handleAddPlane,
  handleImportDxf,
  canImportDxf,
  viewportRef,
  handleRightClick,
  viewportReadout,
  viewportViewOptions,
}: PartEditorPanelProps) {
  // The phone drawer's open flag. It only means anything below the breakpoint
  // (Part.css): above it the cards are always out and the toggle is not shown.
  const [panelsOpen, setPanelsOpen] = useState(false)

  return (
    <div className={`doc-container${panelsOpen ? ' panels-open' : ''}`}>
      <div className="doc-editor">
        <div className="editor-toolbar">
          <PanelsToggle open={panelsOpen} onToggle={() => setPanelsOpen(v => !v)} />
          <div className="mode-selector">
            <button className={`mode-btn ${mode === 'sketch' ? 'active' : ''}`} onClick={() => setMode('sketch')} title="Sketch mode">
              <img src={featureSketchIcon} alt="Sketch" />
            </button>
            <button className={`mode-btn ${mode === 'feature' ? 'active' : ''}`} onClick={() => setMode('feature')} title="Feature mode">
              <img src={featurePartIcon} alt="Feature" />
            </button>
          </div>
          <div className="toolbar-separator" />
          {mode === 'sketch' && <SketchToolbar onResetViewport={() => viewportRef.current?.autoZoomToFit(true)} onImportDxf={handleImportDxf} canImportDxf={canImportDxf} />}
          {mode === 'feature' && (
            <>
              <button className={`editor-btn ${planeSelectionFeatureId ? 'active' : ''}`} title="Sketch" onClick={handleAddSketch}><img src={featureSketchIcon} alt="Sketch" /></button>
              <button className="editor-btn" title="Add plane" onClick={handleAddPlane}><img src={featureAddPlaneIcon} alt="Add plane" /></button>

              <div className="toolbar-separator" />

              <button className="editor-btn" title="Add Extrude (E)" onClick={() => handleAddFeature('extrude', { sketchQuery: '', distance: DEFAULT_EXTRUDE_DISTANCE })}><img src={featureExtrudeIcon} alt="Add Extrude" /></button>
              <button className="editor-btn" title="Add Revolve" onClick={() => handleAddFeature('revolve', { sketchQuery: '', angle: 360 })}><img src={featureRevolveIcon} alt="Add Revolve" /></button>
              <button className="editor-btn" title="Add Sweep" onClick={() => handleAddFeature('sweep', { sketchQuery: '', pathQuery: '' })}><img src={featureSweepIcon} alt="Add Sweep" /></button>
              <button className="editor-btn" title="Add Wrap" onClick={() => handleAddFeature('wrap', { sketchQuery: '' })}><img src={featureWrapIcon} alt="Add Wrap" /></button>
              <button className="editor-btn" title="Add Helix" onClick={() => handleAddFeature('helix')}><img src={featureHelixIcon} alt="Add Helix" /></button>
              <button className="editor-btn" title="Convert to sheet metal" onClick={() => handleAddFeature('sheet_metal_start')}><img src={featureSheetMetalIcon} alt="Convert to sheet metal" /></button>
              <button className="editor-btn" title="Edge flange" onClick={() => handleAddFeature('sheet_edge_flange')}><img src={featureEdgeFlangeIcon} alt="Edge flange" /></button>
              <button className="editor-btn" title="Add Fillet" onClick={() => handleAddFeature('fillet')}><img src={featureFilletIcon} alt="Add Fillet" /></button>
              <button className="editor-btn" title="Add Chamfer" onClick={() => handleAddFeature('chamfer')}><img src={featureChamferIcon} alt="Add Chamfer" /></button>
              <button className="editor-btn" title="Add Shell" onClick={() => handleAddFeature('shell')}><img src={featureShellIcon} alt="Add Shell" /></button>
              <button className="editor-btn" title="Move Face" onClick={() => handleAddFeature('move_face')}><img src={featureMoveFaceIcon} alt="Move Face" /></button>
              <button className="editor-btn" title="Delete Face" onClick={() => handleAddFeature('delete_face')}><img src={featureDeleteFaceIcon} alt="Delete Face" /></button>
              <button className="editor-btn" title="Add Hole" onClick={() => handleAddFeature('hole')}><img src={featureHoleIcon} alt="Add Hole" /></button>
              <button className="editor-btn" title="Add Boolean" onClick={() => handleAddFeature('boolean')}><img src={featureBooleanIcon} alt="Add Boolean" /></button>
              <button className="editor-btn" title="Add Transform" onClick={() => handleAddFeature('transform')}><img src={featureTransformIcon} alt="Add Transform" /></button>
              <button className="editor-btn" title="Add Mirror" onClick={() => handleAddFeature('mirror')}><img src={featureMirrorIcon} alt="Add Mirror" /></button>
              <button className="editor-btn" title="Add Split" onClick={() => handleAddFeature('split')}><img src={featureSplitIcon} alt="Add Split" /></button>
              <button className="editor-btn" title="Add Linear Pattern" onClick={() => handleAddFeature('linear_pattern')}><img src={featureLinearPatternIcon} alt="Add Linear Pattern" /></button>
              <button className="editor-btn" title="Add Circular Pattern" onClick={() => handleAddFeature('circular_pattern')}><img src={featureCircularPatternIcon} alt="Add Circular Pattern" /></button>
              <button className="editor-btn" title="Add Curve Pattern" onClick={() => handleAddFeature('curve_pattern', { pathQuery: '' })}><img src={featureCurvePatternIcon} alt="Add Curve Pattern" /></button>
              <button className="editor-btn" title="Add Instance Pattern" onClick={() => handleAddFeature('instance_pattern')}><img src={featureInstancePatternIcon} alt="Add Instance Pattern" /></button>
              <button className="editor-btn" title="Delete Part" onClick={() => handleAddFeature('delete_body')}><img src={featureDeleteBodyIcon} alt="Delete Part" /></button>
              <button className="editor-btn" title="Add Variable" onClick={() => handleAddFeature('variable')}><img src={featureVariableIcon} alt="Add Variable" /></button>
            </>
          )}
        </div>

        {(solveError || error || autosaveError) && (
          <ErrorBanner
            message={solveError ? `Solver error: ${solveError}` : error ? `Error: ${error}` : `Autosave failed: ${autosaveError}`}
            onDismiss={() => { setSolveError(null); setError(null); onDismissAutosaveError?.() }}
          />
        )}
        <div className="viewport-stage">
          <EditorErrorBoundary label="viewport">
            <Viewport
              ref={viewportRef}
              onRightClick={(pos) => handleRightClick(pos)}
              onSelectionContextMenu={(selectionId, pos) => handleRightClick(pos, undefined, 'viewport', selectionId)}
              readout={viewportReadout}
              viewOptions={viewportViewOptions}
            />
          </EditorErrorBoundary>
          <LoadingOverlay isDocumentLoading={loading} />
          {/* The overlay containers are positioning-only and click-through;
              each panel opts back in (Glass.css `.glass-panel`). */}
          {leftOverlay && <div className="floating-left">{leftOverlay}</div>}
          {rightOverlay && <div className="floating-right">{rightOverlay}</div>}
        </div>
      </div>
      {rightPanel}
    </div>
  )
}
