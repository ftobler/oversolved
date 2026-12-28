import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { formatBugReportMarkdown } from '@/adapters/telemetry'
import { useBugReportStore } from '@/stores/bugReportStore'
import { useEditorModeStore } from '@/stores/editorModeStore'
import { editorState } from '@/stores/editorState'
import { DEFAULT_PART_EDITOR_DATA, usePartEditorStore } from '@/stores/partEditorStore'
import { captureReportContext, setReportEditorReader } from '@/stores/reportContext'
import { useSectionStore } from '@/stores/sectionStore'
import { useSketchUiStore } from '@/stores/sketchEditorStore'
import { setViewportViewReader, type ViewportView } from '@/viewport/viewportView'
import { SECTION_HANDLE_FEATURE_ID } from '@/viewport/sectionHandle'
import type { PartFeature } from '@/types/cad'

const FEATURES: PartFeature[] = [
  { id: 'sk1', kind: 'sketch', label: 'sketch 1' },
  { id: 'ex1', kind: 'extrude', label: 'extrude 1', extrude: { sketch: '$sk1', distance: 10 } },
  { id: 'sk2', kind: 'sketch', label: 'sketch 2' },
]

const VIEW: ViewportView = {
  position: [10, 20, 30],
  target: [1, 2, 3],
  up: [0, 1, 0],
  zoom: 2,
  projection: 'parallel',
  width: 800,
  height: 600,
}

let uninstall: (() => void)[] = []

beforeEach(() => {
  uninstall = []
  useBugReportStore.getState().discard()
  useEditorModeStore.setState({ activeEditor: 'part' })
  usePartEditorStore.setState({ ...DEFAULT_PART_EDITOR_DATA, features: FEATURES })
  useSectionStore.getState().reset()
  useSketchUiStore.setState({ showConstraintTiles: true })
  editorState.setState({ editingFeatureId: null, activeTool: null, activePickField: null })
})

afterEach(() => {
  for (const remove of uninstall) remove()
  useEditorModeStore.setState({ activeEditor: null })
  editorState.setState({ editingFeatureId: null, activeTool: null, activePickField: null })
})

describe('captureReportContext', () => {
  it('names the feature being edited, the tool and the armed pick field', () => {
    editorState.setState({
      editingFeatureId: 'sk2',
      activeTool: 'center_rect',
      activePickField: { featureId: 'ex1', field: 'merge_target' },
    })
    expect(captureReportContext()).toMatchObject({
      editing: { id: 'sk2', label: 'sketch 2' },
      tool: 'center rect',
      pickField: { id: 'ex1', label: 'extrude 1', field: 'merge target' },
    })
  })

  it('says nothing is edited when no feature editor is open', () => {
    expect(captureReportContext()).toEqual({
      editing: null, tool: null, pickField: null, sectionView: false, constraintSymbols: true,
    })
  })

  it('reads the section view and the constraint symbol switch', () => {
    useSectionStore.getState().setEnabled(true)
    useSketchUiStore.setState({ showConstraintTiles: false })
    editorState.setState({ activePickField: { featureId: SECTION_HANDLE_FEATURE_ID, field: 'plane' } })
    expect(captureReportContext()).toMatchObject({
      sectionView: true,
      constraintSymbols: false,
      pickField: { label: 'the section view', field: 'plane' },
    })
  })

  // An armed chip of the report means an open, started draft, which keeps its
  // context, so normally no capture sees one. Should one do so, the chip still
  // says nothing about what the user was doing.
  it('leaves out the pick field of the report itself', () => {
    editorState.setState({ activePickField: { featureId: 'bug-report:set-1', field: 'picks' } })
    expect(captureReportContext().pickField).toBeNull()
  })

  it('carries the camera only while a viewport publishes it', () => {
    expect(captureReportContext()).not.toHaveProperty('camera')
    const remove = setViewportViewReader(() => VIEW)
    expect(captureReportContext().camera).toEqual(VIEW)
    remove()
    expect(captureReportContext()).not.toHaveProperty('camera')
  })

  it('takes the assembly state from its page, without the part editor fields', () => {
    useEditorModeStore.setState({ activeEditor: 'assembly' })
    // Left over from a part: never reported for another editor.
    editorState.setState({ editingFeatureId: 'sk2', activeTool: 'line' })
    uninstall.push(setReportEditorReader(() => ({
      editing: { id: 'm1', label: "mate 'Hinge'" }, pickField: null,
    })))
    expect(captureReportContext()).toEqual({
      editing: { id: 'm1', label: "mate 'Hinge'" }, pickField: null, sectionView: false,
    })
  })

  it('has no section view in a drawing', () => {
    useEditorModeStore.setState({ activeEditor: 'drawing' })
    uninstall.push(setReportEditorReader(() => ({ editing: null, tool: 'note', pickField: null })))
    expect(captureReportContext()).toEqual({ editing: null, tool: 'note', pickField: null })
  })

  it('is empty outside every editor', () => {
    useEditorModeStore.setState({ activeEditor: null })
    editorState.setState({ editingFeatureId: 'sk2' })
    expect(captureReportContext()).toEqual({})
  })
})

describe('the context of a report', () => {
  it('is the one from opening the panel, also when the editor closes afterwards', () => {
    editorState.setState({ editingFeatureId: 'sk2' })
    uninstall.push(setViewportViewReader(() => VIEW))
    useBugReportStore.getState().openReport([])
    editorState.setState({ editingFeatureId: null })
    uninstall.push(setViewportViewReader(() => ({ ...VIEW, zoom: 9 })))
    expect(useBugReportStore.getState().context).toMatchObject({
      editing: { id: 'sk2', label: 'sketch 2' },
      camera: { zoom: 2 },
    })
  })

  it('stays the first one when the button is pressed again on an open, started draft', () => {
    editorState.setState({ editingFeatureId: 'sk2' })
    uninstall.push(setViewportViewReader(() => VIEW))
    useBugReportStore.getState().openReport([])
    useBugReportStore.getState().setText({ title: 'Started' })
    editorState.setState({ editingFeatureId: null })
    uninstall.push(setViewportViewReader(() => ({ ...VIEW, zoom: 9 })))
    useBugReportStore.getState().openReport([])
    expect(useBugReportStore.getState().context).toMatchObject({
      editing: { id: 'sk2', label: 'sketch 2' },
      camera: { zoom: 2 },
    })
  })

  it('is taken again when the button is pressed on an open, empty panel', () => {
    editorState.setState({ editingFeatureId: 'sk2' })
    useBugReportStore.getState().openReport([])
    editorState.setState({ editingFeatureId: 'ex1' })
    useBugReportStore.getState().openReport([])
    expect(useBugReportStore.getState().context?.editing?.label).toBe('extrude 1')
  })

  it('is taken again when a kept draft is reopened, and goes with a discard', () => {
    editorState.setState({ editingFeatureId: 'sk2' })
    useBugReportStore.getState().openReport([])
    useBugReportStore.getState().setText({ title: 'Kept' })
    useBugReportStore.getState().close()
    editorState.setState({ editingFeatureId: 'ex1' })
    useBugReportStore.getState().openReport([])
    expect(useBugReportStore.getState().context?.editing?.label).toBe('extrude 1')
    useBugReportStore.getState().discard()
    expect(useBugReportStore.getState().context).toBeNull()
  })

  it('reads in plain words, with ids only in the JSON', () => {
    editorState.setState({ editingFeatureId: 'sk2' })
    uninstall.push(setViewportViewReader(() => VIEW))
    const md = formatBugReportMarkdown({ title: 'boom', context: captureReportContext() })
    const [text, json] = md.split('```json')
    expect(text).toContain('## Context\n\nEditing sketch 2, no tool active.')
    expect(text).not.toContain('sk2')
    expect(json).toContain('"id": "sk2"')
  })
})
