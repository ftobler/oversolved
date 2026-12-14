// While a sketch is the open edit every part-level feature add is closed: the
// Feature tab and the Sheet tab read one verdict, the same one the command
// table reports, so a toolbar button and its command cannot disagree. The tip
// keeps the action name; the lock is the disabled state alone. The mode tabs
// stay clickable (looking at another tab is not an action), flat view keeps its
// own sheet gate because it toggles a view and never commits the sketch, and a
// non-sketch feature edit locks nothing: that edit still commits before an add.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react'
import PartEditorPanel from '@/pages/PartEditorPanel'
import type { PartToolbarMode } from '@/pages/partToolbarMode'
import { useEditorState } from '@/hooks/useEditorState'
import { NEEDS_CLOSED_SKETCH } from '@/utils/sketchTool'

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule())
vi.mock('../../components/Toolbar/SketchToolbar', () => ({ default: () => null }))
vi.mock('../../components/dialogs/LoadingOverlay', () => ({ default: () => null }))

// The one view control in the tool band that is not a feature add: it flips the
// sheet view, keeps its own sheet-metal verdict, and never commits the open
// sketch.
const EXEMPT_TITLES = new Set(['Toggle flat view'])

// Every tool button in the band. The panels toggle is a disclosure, not a tool,
// and the mode buttons are not editor-btn at all.
function toolButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('.editor-toolbar button.editor-btn:not(.panels-toggle)')]
}

function titles(): string[] {
  return toolButtons().map(button => button.title)
}

function renderPanel(mode: PartToolbarMode) {
  const handleAddFeature = vi.fn()
  const handleAddSketch = vi.fn()
  const handleAddPlane = vi.fn()
  const setMode = vi.fn()
  const utils = render(
    <PartEditorPanel
      mode={mode}
      setMode={setMode}
      isAutomatic={false}
      loading={false}
      planeSelectionFeatureId={null}
      handleAddFeature={handleAddFeature}
      handleAddSketch={handleAddSketch}
      handleAddPlane={handleAddPlane}
      handleImportDxf={vi.fn()}
      canImportDxf={false}
      viewportRef={{ current: null }}
      handleRightClick={vi.fn()}
      onToggleFlatView={vi.fn()}
      canAddSheetEnd={true}
      sheetGate={true}
    />,
  )
  return { ...utils, handleAddFeature, handleAddSketch, handleAddPlane, setMode }
}

beforeEach(() => {
  useEditorState.setState({ activeFeatureId: null, editingFeatureId: null })
})

afterEach(() => {
  cleanup()
  useEditorState.setState({ activeFeatureId: null, editingFeatureId: null })
})

describe('the Feature tab while a sketch is the open edit', () => {
  it('disables every tool, the sketch and plane doors included', () => {
    useEditorState.setState({ activeFeatureId: 'sk1' })
    renderPanel('feature')
    const buttons = toolButtons()
    // The count is a floor, not a list: a tool added later without the gate
    // fails this test by being enabled, and one added without the class fails
    // by the count drop.
    expect(buttons.length).toBeGreaterThanOrEqual(20)
    for (const button of buttons) {
      expect(button.disabled, button.title).toBe(true)
      expect(button.title, button.title).not.toContain(NEEDS_CLOSED_SKETCH)
    }
  })

  it('does not add anything from a disabled tool', () => {
    useEditorState.setState({ activeFeatureId: 'sk1' })
    const { handleAddFeature, handleAddSketch, handleAddPlane } = renderPanel('feature')
    for (const button of toolButtons()) fireEvent.click(button)
    expect(handleAddFeature).not.toHaveBeenCalled()
    expect(handleAddSketch).not.toHaveBeenCalled()
    expect(handleAddPlane).not.toHaveBeenCalled()
  })
})

describe('the Sheet tab while a sketch is the open edit', () => {
  it('disables the adds and leaves the flat-view toggle available', () => {
    useEditorState.setState({ activeFeatureId: 'sk1' })
    renderPanel('sheet')
    const buttons = toolButtons()
    expect(buttons.length).toBe(4)
    for (const button of buttons) {
      expect(button.disabled, button.title).toBe(!EXEMPT_TITLES.has(button.title))
    }
    expect(screen.getByTitle('Toggle flat view')).toBeEnabled()
  })
})

describe('the tabs and the tips', () => {
  it('keeps every mode tab clickable while the tools are locked', () => {
    useEditorState.setState({ activeFeatureId: 'sk1' })
    const { setMode } = renderPanel('feature')
    for (const [title, mode] of [
      ['Sketch mode', 'sketch'],
      ['Feature mode', 'feature'],
      ['Sheet metal mode', 'sheet'],
    ] as const) {
      expect(screen.getByTitle(title)).toBeEnabled()
      fireEvent.click(screen.getByTitle(title))
      expect(setMode).toHaveBeenLastCalledWith(mode)
    }
  })

  it('keeps the same action-name tip locked and unlocked', () => {
    renderPanel('feature')
    const unlocked = titles()
    act(() => { useEditorState.setState({ activeFeatureId: 'sk1' }) })
    expect(titles()).toEqual(unlocked)
    expect(toolButtons().every(button => button.disabled)).toBe(true)
  })
})

describe('the gate outside a sketch edit', () => {
  it('enables every tool with no edit open', () => {
    renderPanel('feature')
    const buttons = toolButtons()
    expect(buttons.length).toBeGreaterThanOrEqual(20)
    for (const button of buttons) expect(button.disabled, button.title).toBe(false)
  })

  it('leaves a non-sketch feature edit unlocked, the narrowing this bug keeps', () => {
    useEditorState.setState({ editingFeatureId: 'ex1' })
    renderPanel('feature')
    for (const button of toolButtons()) expect(button.disabled, button.title).toBe(false)
  })
})
