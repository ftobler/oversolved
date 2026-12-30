// The Sheet metal tab gathers the sheet tools in one place so the Feature tab
// stays the general one. The tab runs the flat-view command through the page,
// which is what makes its refusal visible: a toolbar button's own click does
// not inspect a command Result. The tools that need a sheet-metal body are
// disabled with the same verdict the command registry reports.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, screen, fireEvent } from '@testing-library/react'
import PartEditorPanel from '@/pages/PartEditorPanel'
import type { PartToolbarMode } from '@/pages/partToolbarMode'
import { NEEDS_SHEET_METAL } from '@/utils/sheetMetalPart'
import type { ToolGate } from '@/utils/toolGate'
import { CommandRegistryProvider } from '@/contexts/CommandRegistryContext'
import { partContext, partRegistry } from './commandFixtures'

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule())
vi.mock('../../components/Toolbar/SketchToolbar', () => ({ default: () => null }))
vi.mock('../../components/dialogs/LoadingOverlay', () => ({ default: () => null }))

const SHEET_TOOLS = [
  { title: 'Convert to sheet metal', kind: 'sheet_metal_start' },
  { title: 'Edge flange', kind: 'sheet_edge_flange' },
  { title: 'Bend', kind: 'sheet_bend' },
  { title: 'End sheet metal', kind: 'sheet_metal_end' },
] as const

function renderPanel(
  mode: PartToolbarMode,
  { canAddSheetEnd = true, canToggleFlatView = true, isAutomatic = false, sheetGate = true as ToolGate } = {},
) {
  const handleAddFeature = vi.fn()
  const onToggleFlatView = vi.fn()
  const setMode = vi.fn()
  const utils = render(
    <CommandRegistryProvider value={partRegistry(partContext())}>
      <PartEditorPanel
        mode={mode}
        setMode={setMode}
        isAutomatic={isAutomatic}
        loading={false}
        planeSelectionFeatureId={null}
        handleAddFeature={handleAddFeature}
        handleAddSketch={vi.fn()}
        handleAddPlane={vi.fn()}
        handleImportDxf={vi.fn()}
        canImportDxf={false}
        viewportRef={{ current: null }}
        handleRightClick={vi.fn()}
        onToggleFlatView={onToggleFlatView}
        handleOpenDerivePicker={vi.fn()}
        canAddSheetEnd={canAddSheetEnd}
        canToggleFlatView={canToggleFlatView}
        sheetGate={sheetGate}
      />
    </CommandRegistryProvider>,
  )
  return { ...utils, handleAddFeature, onToggleFlatView, setMode }
}

describe('PartEditorPanel sheet metal tab', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })
  afterEach(() => cleanup())

  it('offers the four sheet tabs in order', () => {
    renderPanel('feature')
    const titles = [...document.querySelectorAll('.mode-selector .mode-btn')]
      .map(button => button.getAttribute('title'))
    expect(titles).toEqual(['Sketch mode', 'Feature mode', 'Sheet metal mode'])
    // The selector is one pressed-button group and reports whether the shown
    // tab is the app's pick, which is what colours the thumb.
    const selector = document.querySelector('.mode-selector')!
    expect(selector.getAttribute('role')).toBe('group')
    expect(selector.getAttribute('data-auto')).toBe('false')
    expect(screen.getByTitle('Feature mode')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTitle('Sketch mode')).toHaveAttribute('aria-pressed', 'false')
  })

  it('marks the shown tab as automatic for the thumb', () => {
    const { unmount } = renderPanel('sketch', { isAutomatic: true })
    expect(document.querySelector('.mode-selector')!.getAttribute('data-auto')).toBe('true')
    unmount()
    renderPanel('sheet')
    expect(document.querySelector('.mode-selector')!.getAttribute('data-auto')).toBe('false')
  })

  it('shows the sheet tools in order, flat view after the separator', () => {
    renderPanel('sheet')
    const tools = [...document.querySelectorAll('.editor-toolbar button.editor-btn:not(.panels-toggle)')]
    expect(tools.map(button => button.getAttribute('title')))
      .toEqual([...SHEET_TOOLS.map(tool => tool.title), 'Toggle flat view'])
    // Flat view is its own group: the gap sits directly before its button.
    expect(screen.getByTitle('Toggle flat view').previousElementSibling?.className)
      .toContain('toolbar-group-gap')
    // The Sketch and plane buttons stay a Feature tab concern.
    expect(screen.queryByTitle('Sketch')).toBeNull()
    expect(screen.queryByTitle('Add plane')).toBeNull()
    expect(screen.queryByTitle('Derive Part')).toBeNull()
  })

  it('keeps every sheet tool off the Feature tab', () => {
    renderPanel('feature')
    for (const tool of SHEET_TOOLS) {
      expect(screen.queryByTitle(tool.title)).toBeNull()
    }
    expect(screen.queryByTitle('Toggle flat view')).toBeNull()
  })

  it('adds each sheet feature through handleAddFeature', () => {
    const { handleAddFeature } = renderPanel('sheet')
    for (const tool of SHEET_TOOLS) {
      fireEvent.click(screen.getByTitle(tool.title))
      expect(handleAddFeature).toHaveBeenLastCalledWith(tool.kind)
    }
    expect(handleAddFeature).toHaveBeenCalledTimes(SHEET_TOOLS.length)
  })

  it('disables End sheet metal until a tracked sheet exists', () => {
    const { handleAddFeature } = renderPanel('sheet', { canAddSheetEnd: false })
    const end = screen.getByTitle('End sheet metal')
    expect(end).toBeDisabled()
    fireEvent.click(end)
    expect(handleAddFeature).not.toHaveBeenCalled()
    // The other add tools do not depend on a tracked sheet.
    expect(screen.getByTitle('Convert to sheet metal')).toBeEnabled()
    expect(screen.getByTitle('Edge flange')).toBeEnabled()
    expect(screen.getByTitle('Bend')).toBeEnabled()
  })

  it('disables Toggle flat view until a tracked sheet exists', () => {
    const { onToggleFlatView } = renderPanel('sheet', { canToggleFlatView: false })
    const flat = screen.getByTitle('Toggle flat view')
    expect(flat).toBeDisabled()
    fireEvent.click(flat)
    expect(onToggleFlatView).not.toHaveBeenCalled()
  })

  it('greys the tools that need a sheet-metal body on a plain part, keeping their names', () => {
    const { handleAddFeature, onToggleFlatView } = renderPanel('sheet', {
      canAddSheetEnd: true,
      sheetGate: NEEDS_SHEET_METAL,
    })
    // The lock is the sheet-metal identity, not the tracked-sheet condition:
    // End is disabled here even though canAddSheetEnd says a sheet exists.
    for (const title of ['Edge flange', 'Bend', 'Toggle flat view', 'End sheet metal']) {
      expect(screen.getByTitle(title)).toBeDisabled()
    }
    fireEvent.click(screen.getByTitle('Edge flange'))
    fireEvent.click(screen.getByTitle('Bend'))
    fireEvent.click(screen.getByTitle('Toggle flat view'))
    expect(handleAddFeature).not.toHaveBeenCalled()
    expect(onToggleFlatView).not.toHaveBeenCalled()
    // Convert is how a plain part becomes sheet metal: it stays armed.
    expect(screen.getByTitle('Convert to sheet metal')).toBeEnabled()
  })

  it('enables the sheet-metal-body tools on a sheet-metal part', () => {
    renderPanel('sheet')
    expect(screen.getByTitle('Edge flange')).toBeEnabled()
    expect(screen.getByTitle('Toggle flat view')).toBeEnabled()
  })

  it('runs the page flat-view command from its button', () => {
    const { onToggleFlatView } = renderPanel('sheet')
    fireEvent.click(screen.getByTitle('Toggle flat view'))
    expect(onToggleFlatView).toHaveBeenCalledOnce()
  })

  it('switches to the Sheet tab through the mode callback', () => {
    const { setMode } = renderPanel('feature')
    fireEvent.click(screen.getByTitle('Sheet metal mode'))
    expect(setMode).toHaveBeenCalledWith('sheet')
  })
})
