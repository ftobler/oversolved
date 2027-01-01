import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import SketchToolbar from '@/components/Toolbar/SketchToolbar'
import { CommandRegistryProvider } from '@/contexts/CommandRegistryContext'
import type { CommandName } from '@/utils/core/commandNames'
import type { CommandTableView } from '@/utils/core/commandSpec'
import { useSketchUiStore, type DialogState } from '@/stores/sketchEditorStore'
import { COMMAND_DIALOG_DEFAULTS } from '@/pages/commandDialogs'

const noop = () => {}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function toolbarRegistry(execute: (id: CommandName, params?: unknown) => void): CommandTableView {
  return {
    has: () => true,
    enabled: () => true,
    execute: (id, params) => { execute(id, params); return { ok: true, createdIds: [] } },
    specs: () => [],
    subscribe: () => () => {},
    revision: () => 0,
  }
}

// The toolbar's three numeric buttons collect their values through the keyed
// commandDialogs adapters: the default input comes from that file, and the
// confirm payload is parsed there before the registry executes the command.
describe('SketchToolbar dialog buttons', () => {
  it.each([
    ['toolbar:fillet_corners', 'fillet', '3*2', 'fillet_corners', { radius: 6 }],
    ['toolbar:pattern_entities', 'pattern', '4 12', 'pattern_entities', { count: 4, pitch: 12 }],
    ['toolbar:apply_offset', 'offset', '2+1', 'apply_offset', { distance: 3 }],
  ] as const)('%s opens the %s adapter', (handle, key, input, command, payload) => {
    let captured: DialogState | undefined
    vi.spyOn(useSketchUiStore.getState(), 'openDialog').mockImplementation(opts => { captured = opts })
    vi.spyOn(useSketchUiStore.getState(), 'closeDialog').mockImplementation(noop)
    const execute = vi.fn()
    const { container } = render(
      <CommandRegistryProvider value={toolbarRegistry(execute)}>
        <SketchToolbar onImportDxf={() => {}} canImportDxf={false} />
      </CommandRegistryProvider>,
    )

    fireEvent.click(container.querySelector(`[data-oversolved-handle="${handle}"]`)!)

    expect(captured).toBeDefined()
    expect(captured!.defaultValue).toBe(COMMAND_DIALOG_DEFAULTS[key])
    captured!.onConfirm!(input)
    expect(execute).toHaveBeenCalledWith(command, payload)
  })
})
