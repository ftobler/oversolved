// The editors show exactly one Save: the toolbar's, left of the header. It
// carries the unsaved state as a tint (no dot, no second header button), and
// clicking it runs the same editor save Ctrl+S and "Save & Exit" run.
// Rendered with the real AppHeader, since the duplicate lived in the header.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import PartToolbar from '@/pages/PartToolbar'
import AssemblyToolbar from '@/pages/AssemblyToolbar'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { CommandRegistryProvider } from '@/contexts/CommandRegistryContext'
import { assemblyRegistry, partRegistry, storeBackedAssemblyContext } from './commandFixtures'

function renderToolbar(Toolbar: typeof PartToolbar, handleSave: () => Promise<boolean>) {
  const registry = Toolbar === PartToolbar ? partRegistry() : assemblyRegistry(storeBackedAssemblyContext())
  const common = { docName: 'Doc', onRename: vi.fn(), handleSave, handleClone: vi.fn() }
  return render(
    <CommandRegistryProvider value={registry}>
      <MemoryRouter initialEntries={['/workspaces/w/doc']}>
        {Toolbar === PartToolbar
          ? <PartToolbar {...common} onImport={vi.fn()} onExport={vi.fn()} />
          : <AssemblyToolbar {...common} onImport={vi.fn()} onExport={vi.fn()} />}
      </MemoryRouter>
    </CommandRegistryProvider>,
  )
}

const saveButtons = () => screen.queryAllByRole('button', { name: /save/i })

function reset() {
  act(() => {
    useUnsavedChangesStore.getState().setDirty(false)
    useUnsavedChangesStore.getState().setSaveHandler(null)
    useUnsavedChangesStore.getState().dismissConfirm()
  })
}

describe.each([
  ['part editor', PartToolbar],
  ['assembly editor', AssemblyToolbar],
])('%s Save button', (_name, Toolbar) => {
  beforeEach(reset)
  afterEach(reset)

  it('is the only Save, and is not tinted while clean', () => {
    const { container } = renderToolbar(Toolbar, vi.fn(async () => true))
    expect(saveButtons()).toHaveLength(1)
    expect(saveButtons()[0].getAttribute('data-dirty')).toBeNull()
    expect(saveButtons()[0].classList.contains('dirty')).toBe(false)
    expect(saveButtons()[0].getAttribute('title')).toBe('Save (Ctrl+S)')
    expect(saveButtons()[0].getAttribute('aria-description')).toBeNull()
    expect(container.querySelector('.header-dirty-dot')).toBeNull()
  })

  it('stays the only Save when dirty, tinted, with no dot', () => {
    const save = vi.fn(async () => true)
    act(() => {
      useUnsavedChangesStore.getState().setSaveHandler(save)
      useUnsavedChangesStore.getState().setDirty(true)
    })
    const { container } = renderToolbar(Toolbar, save)
    expect(saveButtons()).toHaveLength(1)
    const button = saveButtons()[0]
    expect(button.getAttribute('aria-label')).toBe('Save')
    expect(button.getAttribute('data-dirty')).toBe('true')
    expect(button.classList.contains('dirty')).toBe(true)
    // The hover tip always names the shortcut; the pending state is the dot
    // (AppHeader.css) and the description.
    expect(button.getAttribute('title')).toBe('Save (Ctrl+S)')
    expect(button.getAttribute('aria-description')).toBe('Unsaved changes')
    expect(container.querySelector('.header-dirty-dot')).toBeNull()
    expect(container.querySelector('.workspace-dirty')).toBeNull()
  })

  // The fake save clears dirty the way the editors' saveDoc does: the button
  // itself never clears it (toolbarSave.midSaveEdit covers why).
  it('clicking it saves, and the tint drops once the save clears dirty', async () => {
    const save = vi.fn(async () => {
      useUnsavedChangesStore.getState().setDirty(false)
      return true
    })
    act(() => { useUnsavedChangesStore.getState().setDirty(true) })
    renderToolbar(Toolbar, save)

    await act(async () => { fireEvent.click(saveButtons()[0]) })
    expect(save).toHaveBeenCalledTimes(1)
    expect(useUnsavedChangesStore.getState().dirty).toBe(false)
    expect(saveButtons()).toHaveLength(1)
    expect(saveButtons()[0].getAttribute('data-dirty')).toBeNull()
  })

  it('a failed save keeps dirty and the tint', async () => {
    const save = vi.fn(async () => false)
    act(() => { useUnsavedChangesStore.getState().setDirty(true) })
    renderToolbar(Toolbar, save)

    await act(async () => { fireEvent.click(saveButtons()[0]) })
    expect(save).toHaveBeenCalledTimes(1)
    expect(useUnsavedChangesStore.getState().dirty).toBe(true)
    expect(saveButtons()[0].getAttribute('data-dirty')).toBe('true')
  })
})
