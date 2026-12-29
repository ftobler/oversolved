// Every sketch tool that needs an open sketch is greyed out by its reason,
// through the same verdict its command reports. The tip keeps the action name;
// the reason only reaches a keyboard or script press. The shared select/drag
// modes and the already-gated DXF import are the explicit exceptions, and the
// sketch entry point follows the mirror-image lock (PartEditorPanel.featureLockout):
// while a sketch is the open edit, adding another is refused.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react'
import PartEditorPanel from '@/pages/PartEditorPanel'
import type { PartToolbarMode } from '@/pages/partToolbarMode'
import { CommandRegistryProvider } from '@/contexts/CommandRegistryContext'
import { useEditorState } from '@/hooks/useEditorState'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { useEditorModeStore } from '@/stores/editorModeStore'
import { initializeTools } from '@/tools'
import { NEEDS_OPEN_SKETCH } from '@/utils/sketchTool'
import { partContext, installPartRegistry } from './commandFixtures'

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule())
vi.mock('../../components/dialogs/LoadingOverlay', () => ({ default: () => null }))

// Not sketch tools: the shared select/drag modes and the DXF import, which
// keeps its own canImportDxf gate (the same open-sketch fact, but it
// deliberately words its disabled state as a plain name).
const EXEMPT_HANDLES = new Set([
  'toolbar:set_tool_drag',
  'toolbar:import_dxf',
])

// Selection actions compose their own selection condition on top of the sketch
// gate, so an empty selection keeps them disabled even with a sketch open.
const SELECTION_ACTION_HANDLES = new Set([
  'toolbar:mirror_entities',
  'toolbar:fillet_corners',
  'toolbar:pattern_entities',
  'toolbar:apply_offset',
])

let uninstall: (() => void) | null = null

function toolbarButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('[data-oversolved-handle^="toolbar:"]')]
}

function gatedButtons(): HTMLButtonElement[] {
  return toolbarButtons().filter(button => !EXEMPT_HANDLES.has(button.getAttribute('data-oversolved-handle') ?? ''))
}

function renderPanel(mode: PartToolbarMode) {
  const { registry, uninstall: uninstallRegistry } = installPartRegistry(partContext())
  uninstall = uninstallRegistry
  render(
    <CommandRegistryProvider value={registry}>
      <PartEditorPanel
        mode={mode}
        setMode={vi.fn()}
        isAutomatic={false}
        loading={false}
        planeSelectionFeatureId={null}
        handleAddFeature={vi.fn()}
        handleAddSketch={vi.fn()}
        handleAddPlane={vi.fn()}
        handleImportDxf={vi.fn()}
        canImportDxf={false}
        viewportRef={{ current: null }}
        handleRightClick={vi.fn()}
        onToggleFlatView={vi.fn()}
        handleOpenDerivePicker={vi.fn()}
        canAddSheetEnd={false}
        canToggleFlatView={false}
        sheetGate={true}
      />
    </CommandRegistryProvider>,
  )
}

beforeAll(() => { initializeTools() })

beforeEach(() => {
  useEditorState.setState({ activeFeatureId: null, modeStack: [] })
  useSketchEditorStore.getState().setActiveTool(null)
  useEditorModeStore.getState().setActiveEditor('part')
})

afterEach(() => {
  cleanup()
  uninstall?.()
  uninstall = null
  useSketchEditorStore.getState().setActiveTool(null)
  useEditorState.setState({ activeFeatureId: null })
})

describe('the sketch toolbar without an open sketch', () => {
  it('disables every sketch tool with the shared reason', () => {
    renderPanel('sketch')
    const gated = gatedButtons()
    expect(gated.length).toBeGreaterThan(0)
    for (const button of gated) {
      const handle = button.getAttribute('data-oversolved-handle')
      expect(button.disabled, handle ?? '').toBe(true)
      // The verdict greys the button; the tip keeps the action name.
      expect(button.title, handle ?? '').not.toContain(NEEDS_OPEN_SKETCH)
    }
  })

  it('does not arm anything when a disabled sketch tool is clicked', () => {
    renderPanel('sketch')
    for (const button of gatedButtons()) fireEvent.click(button)
    expect(useSketchEditorStore.getState().activeTool).toBeNull()
  })

  it('leaves the shared modes and the viewport action available', () => {
    renderPanel('sketch')
    expect(screen.getByTitle('Drag (G)')).toBeEnabled()
    // Derive Part belongs to the Feature tab, not the sketch band.
    expect(screen.queryByTitle('Derive Part')).toBeNull()
    // The viewport reset lives on the cube's Home corner now; the button must
    // not come back to the sketch toolbar.
    expect(screen.queryByTitle('Reset Viewport')).toBeNull()
    // The DXF import keeps its own disabled state, not the sketch verdict's wording.
    expect(screen.getByTitle('Import DXF')).toBeDisabled()
  })
})

describe('the sketch toolbar with an open sketch', () => {
  it('enables the drawing tools and lifts the sketch reason from every button', () => {
    useEditorState.setState({ activeFeatureId: 'Sketch1' })
    renderPanel('sketch')
    for (const button of gatedButtons()) {
      const handle = button.getAttribute('data-oversolved-handle') ?? ''
      expect(button.title, handle).not.toContain(NEEDS_OPEN_SKETCH)
      if (!SELECTION_ACTION_HANDLES.has(handle)) expect(button.disabled, handle).toBe(false)
    }
  })

  it('arms a tool from its button while the sketch is open', () => {
    useEditorState.setState({ activeFeatureId: 'Sketch1' })
    renderPanel('sketch')
    fireEvent.click(screen.getByTitle('Line (L)'))
    expect(useSketchEditorStore.getState().activeTool).toBe('line')
  })
})

describe('the sketch entry point', () => {
  it('closes New Sketch with the part-add lock while a sketch is open', () => {
    renderPanel('feature')
    expect(screen.getByTitle('Sketch')).toBeEnabled()

    act(() => { useEditorState.setState({ activeFeatureId: 'Sketch1' }) })
    expect(screen.getByTitle('Sketch')).toBeDisabled()
    // The tip stays the action name; the lock is the disabled state.
    expect(screen.getByTitle('Sketch')).toHaveAttribute('title', 'Sketch')
  })
})
