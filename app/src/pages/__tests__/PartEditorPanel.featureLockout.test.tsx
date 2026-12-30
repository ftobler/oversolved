// While a sketch is the open edit every part-level Feature and Sheet tool is
// closed: the Feature tab and the Sheet tab read one verdict, the same one the
// command table reports, so a toolbar button and its command cannot disagree.
// The Sheet tab's flat view is in the set too because it writes the persisted
// sheet view rather than flipping a viewer flag. The tip keeps the action name;
// the lock is the disabled state alone. The mode tabs stay clickable (looking
// at another tab is not an edit). A non-sketch feature edit still commits
// before a part add, so those tools stay enabled; Derive Part is the exception,
// because its own command refuses while a feature edit is open.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react'
import PartEditorPanel from '@/pages/PartEditorPanel'
import type { PartToolbarMode } from '@/pages/partToolbarMode'
import { CommandRegistryProvider } from '@/contexts/CommandRegistryContext'
import { useEditorState } from '@/hooks/useEditorState'
import { NEEDS_CLOSED_SKETCH } from '@/utils/sketchTool'
import { partContext, partRegistry } from './commandFixtures'

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule())
vi.mock('../../components/Toolbar/SketchToolbar', () => ({ default: () => null }))
vi.mock('../../components/dialogs/LoadingOverlay', () => ({ default: () => null }))

// The exact tool set per tab, in band order. A tool added without the gate
// fails the locked test by being enabled; one removed fails the title match.
const FEATURE_TITLES = [
  'Sketch', 'Add plane',
  'Add Extrude (E)', 'Add Revolve', 'Add Sweep', 'Add Wrap', 'Add Helix',
  'Add Fillet', 'Add Chamfer', 'Add Shell', 'Move Face', 'Delete Face',
  'Add Hole', 'Add Surface Mark', 'Derive Part', 'Add Boolean', 'Add Transform', 'Add Mirror',
  'Add Split', 'Add Linear Pattern', 'Add Circular Pattern', 'Add Curve Pattern',
  'Add Instance Pattern', 'Delete Part', 'Add Expression',
]
const SHEET_TITLES = [
  'Convert to sheet metal', 'Edge flange', 'Bend', 'End sheet metal', 'Toggle flat view',
]

// Every button in the tool band: the mode selector and the panels disclosure
// are not tools, so they are excluded by class rather than by the editor-btn
// class a tool happens to carry today.
function toolButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('.editor-toolbar button:not(.mode-btn):not(.panels-toggle)')]
}

function titles(): string[] {
  return toolButtons().map(button => button.title)
}

function renderPanel(mode: PartToolbarMode) {
  const handleAddFeature = vi.fn()
  const handleAddSketch = vi.fn()
  const handleAddPlane = vi.fn()
  const handleOpenDerivePicker = vi.fn()
  const onToggleFlatView = vi.fn()
  const setMode = vi.fn()
  const utils = render(
    <CommandRegistryProvider value={partRegistry(partContext())}>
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
        onToggleFlatView={onToggleFlatView}
        handleOpenDerivePicker={handleOpenDerivePicker}
        canAddSheetEnd={true}
        canToggleFlatView={true}
        sheetGate={true}
      />
    </CommandRegistryProvider>,
  )
  return { ...utils, handleAddFeature, handleAddSketch, handleAddPlane, handleOpenDerivePicker, onToggleFlatView, setMode }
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
    expect(titles()).toEqual(FEATURE_TITLES)
    for (const button of toolButtons()) {
      expect(button.disabled, button.title).toBe(true)
      expect(button.title, button.title).not.toContain(NEEDS_CLOSED_SKETCH)
    }
  })

  it('does not add anything from a disabled tool', () => {
    useEditorState.setState({ activeFeatureId: 'sk1' })
    const { handleAddFeature, handleAddSketch, handleAddPlane, handleOpenDerivePicker } = renderPanel('feature')
    for (const button of toolButtons()) fireEvent.click(button)
    expect(handleAddFeature).not.toHaveBeenCalled()
    expect(handleAddSketch).not.toHaveBeenCalled()
    expect(handleAddPlane).not.toHaveBeenCalled()
    expect(handleOpenDerivePicker).not.toHaveBeenCalled()
  })
})

describe('the Derive Part button', () => {
  it('lives in the Feature tab only and opens the picker', () => {
    const { handleOpenDerivePicker } = renderPanel('feature')
    expect(screen.getByTitle('Derive Part')).toHaveAttribute('data-oversolved-handle', 'toolbar:derive_part')
    fireEvent.click(screen.getByTitle('Derive Part'))
    expect(handleOpenDerivePicker).toHaveBeenCalledOnce()
  })

  it('stays off the Sketch and Sheet metal tabs', () => {
    renderPanel('sketch')
    expect(screen.queryByTitle('Derive Part')).toBeNull()
    cleanup()
    renderPanel('sheet')
    expect(screen.queryByTitle('Derive Part')).toBeNull()
  })

  it('greys out during a sketch edit and comes back when it closes', () => {
    useEditorState.setState({ activeFeatureId: 'sk1' })
    renderPanel('feature')
    expect(screen.getByTitle('Derive Part')).toBeDisabled()
    act(() => { useEditorState.setState({ activeFeatureId: null }) })
    expect(screen.getByTitle('Derive Part')).toBeEnabled()
  })

  it('greys out during a feature edit and comes back when it closes', () => {
    useEditorState.setState({ editingFeatureId: 'ex1' })
    renderPanel('feature')
    expect(screen.getByTitle('Derive Part')).toBeDisabled()
    act(() => { useEditorState.setState({ editingFeatureId: null }) })
    expect(screen.getByTitle('Derive Part')).toBeEnabled()
  })
})

describe('the Sheet tab while a sketch is the open edit', () => {
  it('disables every sheet tool, flat view included', () => {
    useEditorState.setState({ activeFeatureId: 'sk1' })
    renderPanel('sheet')
    expect(titles()).toEqual(SHEET_TITLES)
    for (const button of toolButtons()) {
      expect(button.disabled, button.title).toBe(true)
    }
  })

  it('does not run the flat-view handler from a disabled tool', () => {
    useEditorState.setState({ activeFeatureId: 'sk1' })
    const { onToggleFlatView } = renderPanel('sheet')
    fireEvent.click(screen.getByTitle('Toggle flat view'))
    expect(onToggleFlatView).not.toHaveBeenCalled()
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
    expect(unlocked).toEqual(FEATURE_TITLES)
    act(() => { useEditorState.setState({ activeFeatureId: 'sk1' }) })
    expect(titles()).toEqual(unlocked)
    expect(toolButtons().every(button => button.disabled)).toBe(true)
  })
})

describe('the gate outside a sketch edit', () => {
  it('enables every tool with no edit open', () => {
    renderPanel('feature')
    expect(titles()).toEqual(FEATURE_TITLES)
    for (const button of toolButtons()) expect(button.disabled, button.title).toBe(false)
  })

  it('enables every sheet tool with no edit open', () => {
    renderPanel('sheet')
    expect(titles()).toEqual(SHEET_TITLES)
    for (const button of toolButtons()) expect(button.disabled, button.title).toBe(false)
  })

  it('re-enables every tool once the sketch edit closes on OK or Cancel', () => {
    useEditorState.setState({ activeFeatureId: 'sk1' })
    renderPanel('feature')
    expect(toolButtons().every(button => button.disabled)).toBe(true)
    // Leaving the sketch edit (OK or Cancel) clears activeFeatureId.
    act(() => { useEditorState.setState({ activeFeatureId: null }) })
    expect(titles()).toEqual(FEATURE_TITLES)
    for (const button of toolButtons()) expect(button.disabled, button.title).toBe(false)
  })

  it('leaves a non-sketch feature edit unlocked except for Derive Part', () => {
    useEditorState.setState({ editingFeatureId: 'ex1' })
    renderPanel('feature')
    expect(titles()).toEqual(FEATURE_TITLES)
    for (const button of toolButtons()) {
      expect(button.disabled, button.title).toBe(button.title === 'Derive Part')
    }
  })
})
