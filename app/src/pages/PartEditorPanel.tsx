import { useState, type ReactNode } from 'react'
import Viewport, { type ViewportHandle } from '@/components/Viewport'
import EditorErrorBoundary from '@/components/misc/EditorErrorBoundary'
import { Icon } from '@/components/shared/Icon'
import SketchToolbar from '@/components/Toolbar/SketchToolbar'
import LoadingOverlay from '@/components/dialogs/LoadingOverlay'
import { PanelsToggle } from '@/components/layout/PanelsToggle'
import { DEFAULT_EXTRUDE_DISTANCE } from '@/utils/yamlMutations'
import { useCommandRegistry, useCommandRevision } from '@/contexts/CommandRegistryContext'
import { useEditorState } from '@/hooks/useEditorState'
import { domHandleProps } from '@/picking'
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
import featureSurfaceMarkIcon from '@/assets/icons/feature-surface-mark.svg'
import featureSheetMetalIcon from '@/assets/icons/feature-sheet-metal.svg'
import featureEdgeFlangeIcon from '@/assets/icons/feature-edge-flange.svg'
import featureSheetBendIcon from '@/assets/icons/feature-sheet-bend.svg'
import featureSheetMetalEndIcon from '@/assets/icons/feature-sheet-metal-end.svg'
import featureSheetFlatIcon from '@/assets/icons/feature-sheet-flat.svg'
import featureSketchIcon from '@/assets/icons/feature-sketch.svg'
import featurePartIcon from '@/assets/icons/feature-part.svg'
import featureAddPlaneIcon from '@/assets/icons/feature-add-plane.svg'
import featureDerivePartIcon from '@/assets/icons/feature-derive-part.svg'
import { toolButtonState, type ToolGate } from '@/utils/toolGate'
import { usePartFeatureToolGate } from '@/hooks/usePartFeatureToolGate'
import type { PartToolbarMode } from './partToolbarMode'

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
  mode: PartToolbarMode
  setMode: (mode: PartToolbarMode) => void
  // True while the shown tab is the one the app evaluated: the thumb's pink
  // fill. Only a manual peek stays neutral.
  isAutomatic: boolean
  loading: boolean
  planeSelectionFeatureId: string | null
  handleAddFeature: (kind: string, extra?: Record<string, unknown>) => void
  // The flat-view command's page entry: the page dispatches toggle_sheet_view
  // and surfaces its refusal, because a button click does not read a Result.
  onToggleFlatView: () => void
  // The derive picker's page entry; the button sits in the Feature tab beside
  // the other whole-part tools and reads the derive_part command's verdict.
  handleOpenDerivePicker: () => void
  // End sheet metal and Toggle flat view need a tracked sheet to act on; the
  // page reads the solve and disables the buttons rather than let them run
  // without a target. Several tracked sheets keep the toggle enabled: the
  // click explains the choice.
  canAddSheetEnd: boolean
  canToggleFlatView: boolean
  // The part's sheet-metal identity lock: the tools that need a sheet-metal
  // body are disabled with this verdict, the same one their command reports.
  // Convert is exempt: it is how a plain part becomes sheet metal.
  sheetGate: ToolGate
  handleAddSketch: () => void
  handleAddPlane: () => void
  // The sketch toolbar's DXF import; the page owns the picker and the write.
  handleImportDxf: () => void
  // True only while the open edit is a sketch, so a feature edit keeps the
  // import greyed out even when the page's mode reads sketch through a manual
  // peek at the Sketch tab.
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
  mode, setMode, isAutomatic,
  loading,
  planeSelectionFeatureId,
  handleAddFeature,
  onToggleFlatView,
  handleOpenDerivePicker,
  canAddSheetEnd,
  canToggleFlatView,
  sheetGate,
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
  const registry = useCommandRegistry()
  // The page installs the spec table from an effect, so the verdicts read here
  // must re-run when the registry announces that table.
  useCommandRevision(registry)
  // The derive verdict reads the open edit through the registry's live context,
  // so subscribe to the edit id to re-run it when an edit opens or closes.
  useEditorState(s => s.editingFeatureId)

  // One verdict per sheet-metal-body button. The same verdict is what the
  // command registry reports, so a greyed button and its command agree; the
  // tip stays the action name, never the reason it is greyed.
  const edgeFlange = toolButtonState('Edge flange', sheetGate)
  const sheetBend = toolButtonState('Bend', sheetGate)
  const endSheet = toolButtonState('End sheet metal', sheetGate)
  const flatView = toolButtonState('Toggle flat view', sheetGate)

  // The part-edit lock, live from the one "sketch is the open edit" fact. While
  // a sketch owns the document every Feature and Sheet tool is refused by the
  // same verdict its command reports, so the buttons and the table agree. Flat
  // view is in the Sheet set because it writes the persisted sheet view, not
  // just a viewer flag. The mode tabs stay clickable: looking at another tab is
  // not a document edit.
  const partEditLocked = usePartFeatureToolGate() !== true
  // Derive Part has its own command lock: a sketch edit locks it through the
  // shared part-level gate, and a feature edit locks it through the command's
  // own verdict, so the button and the command always agree.
  const derivePart = toolButtonState('Derive Part', registry.enabled('derive_part'))

  return (
    <div className={`doc-container${panelsOpen ? ' panels-open' : ''}`}>
      <div className="doc-editor">
        <div className="editor-toolbar">
          <PanelsToggle open={panelsOpen} onToggle={() => setPanelsOpen(v => !v)} />
          <div className="mode-selector" data-mode={mode} data-auto={String(isAutomatic)} role="group" aria-label="Editor mode">
            <span className="mode-thumb" aria-hidden="true" />
            <button className={`mode-btn ${mode === 'sketch' ? 'active' : ''}`} aria-pressed={mode === 'sketch'} onClick={() => setMode('sketch')} title="Sketch mode">
              <Icon src={featureSketchIcon} label="Sketch" />
            </button>
            <button className={`mode-btn ${mode === 'feature' ? 'active' : ''}`} aria-pressed={mode === 'feature'} onClick={() => setMode('feature')} title="Feature mode">
              <Icon src={featurePartIcon} label="Feature" />
            </button>
            <button className={`mode-btn ${mode === 'sheet' ? 'active' : ''}`} aria-pressed={mode === 'sheet'} onClick={() => setMode('sheet')} title="Sheet metal mode">
              <Icon src={featureSheetMetalIcon} label="Sheet metal" />
            </button>
          </div>
          <div className="toolbar-group-gap" />
          {mode === 'sketch' && <SketchToolbar onImportDxf={handleImportDxf} canImportDxf={canImportDxf} />}
          {mode === 'feature' && (
            <>
              <button className={`editor-btn ${planeSelectionFeatureId ? 'active' : ''}`} title="Sketch" disabled={partEditLocked} onClick={handleAddSketch}><Icon src={featureSketchIcon} label="Sketch" /></button>
              <button className="editor-btn" title="Add plane" disabled={partEditLocked} onClick={handleAddPlane}><Icon src={featureAddPlaneIcon} label="Add plane" /></button>

              <div className="toolbar-group-gap" />

              <button className="editor-btn" title="Add Extrude (E)" disabled={partEditLocked} onClick={() => handleAddFeature('extrude', { sketchQuery: '', distance: DEFAULT_EXTRUDE_DISTANCE })}><Icon src={featureExtrudeIcon} label="Add Extrude" /></button>
              <button className="editor-btn" title="Add Revolve" disabled={partEditLocked} onClick={() => handleAddFeature('revolve', { sketchQuery: '', angle: 360 })}><Icon src={featureRevolveIcon} label="Add Revolve" /></button>
              <button className="editor-btn" title="Add Sweep" disabled={partEditLocked} onClick={() => handleAddFeature('sweep', { sketchQuery: '', pathQuery: '' })}><Icon src={featureSweepIcon} label="Add Sweep" /></button>
              <button className="editor-btn" title="Add Wrap" disabled={partEditLocked} onClick={() => handleAddFeature('wrap', { sketchQuery: '' })}><Icon src={featureWrapIcon} label="Add Wrap" /></button>
              <button className="editor-btn" title="Add Helix" disabled={partEditLocked} onClick={() => handleAddFeature('helix')}><Icon src={featureHelixIcon} label="Add Helix" /></button>
              <button className="editor-btn" title="Add Fillet" disabled={partEditLocked} onClick={() => handleAddFeature('fillet')}><Icon src={featureFilletIcon} label="Add Fillet" /></button>
              <button className="editor-btn" title="Add Chamfer" disabled={partEditLocked} onClick={() => handleAddFeature('chamfer')}><Icon src={featureChamferIcon} label="Add Chamfer" /></button>
              <button className="editor-btn" title="Add Shell" disabled={partEditLocked} onClick={() => handleAddFeature('shell')}><Icon src={featureShellIcon} label="Add Shell" /></button>
              <button className="editor-btn" title="Move Face" disabled={partEditLocked} onClick={() => handleAddFeature('move_face')}><Icon src={featureMoveFaceIcon} label="Move Face" /></button>
              <button className="editor-btn" title="Delete Face" disabled={partEditLocked} onClick={() => handleAddFeature('delete_face')}><Icon src={featureDeleteFaceIcon} label="Delete Face" /></button>
              <button className="editor-btn" title="Add Hole" disabled={partEditLocked} onClick={() => handleAddFeature('hole')}><Icon src={featureHoleIcon} label="Add Hole" /></button>
              <button className="editor-btn" title="Add Surface Mark" disabled={partEditLocked} onClick={() => handleAddFeature('surface_mark')}><Icon src={featureSurfaceMarkIcon} label="Add Surface Mark" /></button>
              <button className="editor-btn" title={derivePart.title} disabled={derivePart.disabled} onClick={handleOpenDerivePicker} {...domHandleProps('toolbar:derive_part')}><Icon src={featureDerivePartIcon} label="Derive Part" /></button>
              <button className="editor-btn" title="Add Boolean" disabled={partEditLocked} onClick={() => handleAddFeature('boolean')}><Icon src={featureBooleanIcon} label="Add Boolean" /></button>
              <button className="editor-btn" title="Add Transform" disabled={partEditLocked} onClick={() => handleAddFeature('transform')}><Icon src={featureTransformIcon} label="Add Transform" /></button>
              <button className="editor-btn" title="Add Mirror" disabled={partEditLocked} onClick={() => handleAddFeature('mirror')}><Icon src={featureMirrorIcon} label="Add Mirror" /></button>
              <button className="editor-btn" title="Add Split" disabled={partEditLocked} onClick={() => handleAddFeature('split')}><Icon src={featureSplitIcon} label="Add Split" /></button>
              <button className="editor-btn" title="Add Linear Pattern" disabled={partEditLocked} onClick={() => handleAddFeature('linear_pattern')}><Icon src={featureLinearPatternIcon} label="Add Linear Pattern" /></button>
              <button className="editor-btn" title="Add Circular Pattern" disabled={partEditLocked} onClick={() => handleAddFeature('circular_pattern')}><Icon src={featureCircularPatternIcon} label="Add Circular Pattern" /></button>
              <button className="editor-btn" title="Add Curve Pattern" disabled={partEditLocked} onClick={() => handleAddFeature('curve_pattern', { pathQuery: '' })}><Icon src={featureCurvePatternIcon} label="Add Curve Pattern" /></button>
              <button className="editor-btn" title="Add Instance Pattern" disabled={partEditLocked} onClick={() => handleAddFeature('instance_pattern')}><Icon src={featureInstancePatternIcon} label="Add Instance Pattern" /></button>
              <button className="editor-btn" title="Delete Part" disabled={partEditLocked} onClick={() => handleAddFeature('delete_body')}><Icon src={featureDeleteBodyIcon} label="Delete Part" /></button>
              <button className="editor-btn" title="Add Expression" disabled={partEditLocked} onClick={() => handleAddFeature('variable')}><Icon src={featureVariableIcon} label="Add Expression" /></button>
            </>
          )}
          {mode === 'sheet' && (
            <>
              <button className="editor-btn" title="Convert to sheet metal" disabled={partEditLocked} onClick={() => handleAddFeature('sheet_metal_start')}><Icon src={featureSheetMetalIcon} label="Convert to sheet metal" /></button>
              <button className="editor-btn" title={edgeFlange.title} disabled={partEditLocked || edgeFlange.disabled} onClick={() => handleAddFeature('sheet_edge_flange')}><Icon src={featureEdgeFlangeIcon} label="Edge flange" /></button>
              <button className="editor-btn" title={sheetBend.title} disabled={partEditLocked || sheetBend.disabled} onClick={() => handleAddFeature('sheet_bend')}><Icon src={featureSheetBendIcon} label="Bend" /></button>
              <button className="editor-btn" title={endSheet.title} disabled={partEditLocked || endSheet.disabled || !canAddSheetEnd} onClick={() => handleAddFeature('sheet_metal_end')}><Icon src={featureSheetMetalEndIcon} label="End sheet metal" /></button>

              <div className="toolbar-group-gap" />

              <button className="editor-btn" title={flatView.title} disabled={partEditLocked || flatView.disabled || !canToggleFlatView} onClick={onToggleFlatView}><Icon src={featureSheetFlatIcon} label="Toggle flat view" /></button>
            </>
          )}
        </div>

        <div className="viewport-stage">
          <EditorErrorBoundary scope="viewport">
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
