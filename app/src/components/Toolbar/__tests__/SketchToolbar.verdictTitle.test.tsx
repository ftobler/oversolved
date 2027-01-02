// A toolbar button's tip names the action in every state; the verdict only
// greys the button out. The other half is order: the page installs the command
// specs from an effect, after the toolbar's first render, so a verdict read
// against that empty table must be re-run when the registration lands instead
// of keeping its "unknown command" answer.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import SketchToolbar from '@/components/Toolbar/SketchToolbar'
import PartEditorPanel from '@/pages/PartEditorPanel'
import { CommandRegistryProvider } from '@/contexts/CommandRegistryContext'
import { CommandRegistry, type CommandTableView } from '@/utils/core/commandSpec'
import type { CommandName } from '@/utils/core/commandNames'
import { useCommandRegistration } from '@/pages/hooks/useCommandRegistration'
import { getSketchState, PART_COMMAND_SPECS, type PartCommandContext } from '@/pages/commandEntries'
import { useEditorState } from '@/hooks/useEditorState'
import { initializeTools } from '@/tools'
import { partContext } from '@/pages/__tests__/commandFixtures'

vi.mock('@/components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule())
vi.mock('@/components/dialogs/LoadingOverlay', () => ({ default: () => null }))

// A verdict that cannot be mistaken for a title fragment: any tip carrying it
// has been renamed by the locked state.
const LOCK = 'held for the tooltip test'

function stubRegistry(verdict: true | string): CommandTableView {
  return {
    has: () => true,
    enabled: () => verdict,
    execute: () => ({ ok: true, createdIds: [] }),
    specs: () => [],
    subscribe: () => () => {},
    revision: () => 0,
  }
}

function titleNodes(container: HTMLElement): string[] {
  return [...container.querySelectorAll('[title], [aria-label]')]
    .flatMap(node => [node.getAttribute('title'), node.getAttribute('aria-label')])
    .filter((text): text is string => text !== null)
}

function renderSketchToolbar(registry: CommandTableView) {
  return render(
    <CommandRegistryProvider value={registry}>
      <SketchToolbar onImportDxf={() => {}} canImportDxf={false} />
    </CommandRegistryProvider>,
  )
}

// The page's own wiring: one registry whose context reads the live stores, and
// the spec table installed by the hook the page calls. The registration effect
// runs after the toolbar's first render, which is the order that produced the
// stale verdict.
function RegisteredSpecs({ registry }: { registry: CommandRegistry<PartCommandContext> }) {
  useCommandRegistration('part', registry, PART_COMMAND_SPECS)
  return null
}

function renderAppWired() {
  const registry = new CommandRegistry<PartCommandContext>(() => partContext({ state: getSketchState }))
  render(
    <CommandRegistryProvider value={registry}>
      <SketchToolbar onImportDxf={() => {}} canImportDxf={false} />
      <RegisteredSpecs registry={registry} />
    </CommandRegistryProvider>,
  )
  return registry
}

beforeAll(() => { initializeTools() })

beforeEach(() => {
  useEditorState.setState({
    activeFeatureId: null, activeTool: null, modeStack: [], normalSelection: new Set(), drawConstruction: false,
  })
})

afterEach(() => { cleanup() })

describe('the sketch toolbar names the action, not the verdict', () => {
  it('marks the construction button pressed only while the draw mode is on', () => {
    const { unmount } = renderSketchToolbar(stubRegistry(true))
    const plain = screen.getByTitle('Toggle Construction (Q)')
    expect(plain.className).not.toContain('active')
    unmount()

    useEditorState.setState({ activeTool: 'line', drawConstruction: true })
    renderSketchToolbar(stubRegistry(true))
    expect(screen.getByTitle('Toggle Construction (Q)').className).toContain('active')
    useEditorState.setState({ activeTool: null, drawConstruction: false })
  })

  it('keeps one title for Mirror enabled and disabled, and only flips disabled', () => {
    const { container, unmount } = renderSketchToolbar(stubRegistry(true))
    const enabled = screen.getByTitle('Mirror selection (SHIFT+M)') as HTMLButtonElement
    expect(enabled.disabled).toBe(false)
    const enabledTitles = titleNodes(container)
    unmount()

    const locked = renderSketchToolbar(stubRegistry('select geometry first'))
    const disabled = screen.getByTitle('Mirror selection (SHIFT+M)') as HTMLButtonElement
    expect(disabled.disabled).toBe(true)
    expect(titleNodes(locked.container)).toEqual(enabledTitles)
  })

  it('puts no verdict into any toolbar title', () => {
    const { container } = renderSketchToolbar(stubRegistry(LOCK))
    const titles = titleNodes(container)
    expect(titles.length).toBeGreaterThan(0)
    for (const title of titles) expect(title).not.toContain(LOCK)
    // The other three memoised verdicts read the same registry, so a shared
    // guard covers them by naming the buttons the report saw.
    expect(screen.getByTitle('Fillet corners (SHIFT+F)')).toBeDisabled()
    expect(screen.getByTitle('Pattern entities along X (SHIFT+P)')).toBeDisabled()
    expect(screen.getByTitle('Offset selected entities')).toBeDisabled()
  })

  it('keeps the sheet-metal buttons named when their gate locks them', () => {
    const { container } = render(
      <CommandRegistryProvider value={stubRegistry(true)}>
        <PartEditorPanel
          mode="sheet"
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
          sheetGate={LOCK}
        />
      </CommandRegistryProvider>,
    )
    for (const title of ['Edge flange', 'End sheet metal', 'Toggle flat view']) {
      expect(screen.getByTitle(title), title).toBeDisabled()
    }
    for (const title of titleNodes(container)) expect(title).not.toContain(LOCK)
  })
})

describe('the first render sees a live verdict, not a missing spec', () => {
  it('re-runs the verdict once the page registers its command table', () => {
    useEditorState.setState({ activeFeatureId: 'Sketch1', normalSelection: new Set(['entity:line-1']) })
    const registry = renderAppWired()

    // Offset's spec is true for one selected entity. It was installed after
    // the toolbar first rendered; a kept "unknown command" verdict would leave
    // the button greyed and its command unreadable.
    expect(registry.enabled('apply_offset')).toBe(true)
    expect(screen.getByTitle('Offset selected entities')).toBeEnabled()
  })

  it('matches every button to the verdict the registry now reports', () => {
    useEditorState.setState({ activeFeatureId: 'Sketch1', normalSelection: new Set(['entity:line-1']) })
    const registry = renderAppWired()

    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-oversolved-handle^="toolbar:"]')]
    expect(buttons.length).toBeGreaterThan(0)
    for (const button of buttons) {
      const handle = button.getAttribute('data-oversolved-handle') ?? ''
      // Drag has no command verdict, and the DXF import is a direct page
      // callback, so neither reads an enabled predicate here.
      if (handle === 'toolbar:set_tool_drag' || handle === 'toolbar:import_dxf') continue
      const id = handle.replace(/^toolbar:/, '') as CommandName
      const verdict = registry.enabled(id)
      expect(verdict, id).not.toContain('unknown command')
      expect(button.disabled, id).toBe(verdict !== true)
    }
  })
})
