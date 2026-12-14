// The assembly's file actions are Import STEP and Export assembly. They sit in
// the header's document group after Clone, past the group gap, in that
// order. An open mate or part (instance) editor greys both: that is the same
// editingSubject closeOpenEditor acts on.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import AssemblyToolbar from '@/pages/AssemblyToolbar'
import { useAssemblyStore } from '@/stores/assemblyStore'
import { useEditorModeStore } from '@/stores/editorModeStore'
import { CommandRegistryProvider } from '@/contexts/CommandRegistryContext'
import { assemblyRegistry, storeBackedAssemblyContext } from './commandFixtures'

vi.mock('@/components/layout/AppHeader', () => ({
  default: ({ children, hasFileActions }: { children: React.ReactNode; hasFileActions?: boolean }) =>
    <div data-testid="header" data-has-file-actions={String(hasFileActions ?? false)}>{children}</div>,
}))

function renderToolbar() {
  const onExport = vi.fn()
  const onImport = vi.fn()
  render(
    <CommandRegistryProvider value={assemblyRegistry(storeBackedAssemblyContext())}>
      <AssemblyToolbar
        docName="Assembly"
        onRename={vi.fn()}
        handleSave={vi.fn()}
        handleClone={vi.fn()}
        onImport={onImport}
        onExport={onExport}
      />
    </CommandRegistryProvider>,
  )
  return { onExport, onImport }
}

const exportButton = () => screen.getByRole('button', { name: 'Export assembly' }) as HTMLButtonElement
const importButton = () => screen.getByRole('button', { name: 'Import STEP' }) as HTMLButtonElement
const cloneButton = () => screen.getByRole('button', { name: 'Clone document' })

describe('AssemblyToolbar file actions', () => {
  beforeEach(() => {
    useAssemblyStore.setState({ undoStack: [], redoStack: [], editingSubject: { kind: 'none' } })
    act(() => { useEditorModeStore.getState().setActiveEditor('assembly') })
  })

  afterEach(() => {
    // RTL cleanup runs in its own afterEach; this one can still see the mounted
    // toolbar, so the store writes have to be act-wrapped too.
    act(() => {
      useEditorModeStore.getState().setActiveEditor(null)
      useAssemblyStore.setState({ editingSubject: { kind: 'none' } })
    })
  })

  it('renders Import STEP then Export assembly after Clone past the group gap', () => {
    renderToolbar()

    const gap = document.querySelector('.toolbar-group-gap') as HTMLElement
    expect(gap).not.toBeNull()
    expect(screen.getByTestId('header')).toHaveAttribute('data-has-file-actions', 'true')
    expect(cloneButton().compareDocumentPosition(gap) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(gap.compareDocumentPosition(importButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(importButton().compareDocumentPosition(exportButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('runs the import and the export from the header', () => {
    const { onExport, onImport } = renderToolbar()
    fireEvent.click(importButton())
    fireEvent.click(exportButton())
    expect(onImport).toHaveBeenCalledOnce()
    expect(onExport).toHaveBeenCalledOnce()
  })

  it('disables export while a mate editor is open', () => {
    const { onExport } = renderToolbar()
    act(() => { useAssemblyStore.setState({ editingSubject: { kind: 'mate', id: 'm1' } }) })

    expect(exportButton()).toBeDisabled()
    expect(importButton()).toBeDisabled()
    // The greyed look is the whole disabled signal; the tip keeps the action.
    expect(exportButton()).toHaveAttribute('title', 'Export assembly')
    expect(importButton()).toHaveAttribute('title', 'Import STEP')
    fireEvent.click(exportButton())
    fireEvent.click(importButton())
    expect(onExport).not.toHaveBeenCalled()
  })

  it('disables export while a part editor is open', () => {
    renderToolbar()
    act(() => { useAssemblyStore.setState({ editingSubject: { kind: 'instance', handle: 'hA' } }) })

    expect(exportButton()).toBeDisabled()
  })

  it('re-enables export when the editor closes', () => {
    const { onExport } = renderToolbar()
    act(() => { useAssemblyStore.setState({ editingSubject: { kind: 'mate', id: 'm1' } }) })
    expect(exportButton()).toBeDisabled()

    act(() => { useAssemblyStore.getState().closeEditor() })

    expect(exportButton()).toBeEnabled()
    expect(importButton()).toBeEnabled()
    expect(exportButton()).toHaveAttribute('title', 'Export assembly')
    expect(importButton()).toHaveAttribute('title', 'Import STEP')
    fireEvent.click(exportButton())
    expect(onExport).toHaveBeenCalledOnce()
  })

  // Export is a page-bound callback, so it acts on this assembly even while an
  // unresolved (headless-test) mode store has no editor to route through.
  it('does not take the undo/redo active-editor gate', () => {
    act(() => { useEditorModeStore.getState().setActiveEditor(null) })
    const { onExport } = renderToolbar()

    expect(exportButton()).toBeEnabled()
    fireEvent.click(exportButton())
    expect(onExport).toHaveBeenCalledOnce()
  })
})
