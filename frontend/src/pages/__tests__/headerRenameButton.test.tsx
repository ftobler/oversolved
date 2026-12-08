// The rename button lives in the shared Breadcrumb, so every editor that hands
// its header an onRename gets it in the same place: right after the document
// name, before undo (the Lit Toolbar, user 2026-12-05). Rendered through the
// real AppHeader, since the order is the header's slots as much as the trail's.
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { ReactNode } from 'react'
import PartToolbar from '@/pages/PartToolbar'
import AssemblyToolbar from '@/pages/AssemblyToolbar'
import DrawingToolbar from '@/pages/DrawingToolbar'
import { CommandRegistryProvider } from '@/contexts/CommandRegistryContext'
import { assemblyRegistry, drawingRegistry, partRegistry, storeBackedAssemblyContext } from './commandFixtures'

const carrierMock = vi.hoisted(() => ({
  readWorkspaceMeta: vi.fn(async (workspace: string) => ({ workspace, name: 'shop' })),
}))
vi.mock('@/workspace/idbCarrier', () => carrierMock)

const rename = async () => true
const editors: Record<string, () => ReactNode> = {
  part: () => (
    <CommandRegistryProvider value={partRegistry()}>
      <PartToolbar docName="Bracket" onRename={rename} handleSave={vi.fn()} handleClone={vi.fn()} onImport={vi.fn()} onExport={vi.fn()} />
    </CommandRegistryProvider>
  ),
  assembly: () => (
    <CommandRegistryProvider value={assemblyRegistry(storeBackedAssemblyContext())}>
      <AssemblyToolbar docName="Bracket" onRename={rename} handleSave={vi.fn()} handleClone={vi.fn()} onImport={vi.fn()} onExport={vi.fn()} />
    </CommandRegistryProvider>
  ),
  drawing: () => (
    <CommandRegistryProvider value={drawingRegistry()}>
      <DrawingToolbar
        docName="Bracket" onRename={rename} handleSave={vi.fn()} handleClone={vi.fn()}
        onBaseView={vi.fn()} onProjectedView={vi.fn()} onNote={vi.fn()} onDimension={vi.fn()}
        onExportSvg={vi.fn()} onFit={vi.fn()} canProject={false} canNote={false} canDimension={false}
      />
    </CommandRegistryProvider>
  ),
}

const follows = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0

describe('header rename button', () => {
  it.each(Object.keys(editors))('sits between the document name and undo in the %s editor', async (editor) => {
    render(
      <MemoryRouter initialEntries={['/workspaces/ws/entries/e1']}>
        <Routes>
          <Route path="/workspaces/:workspaceId/entries/:entryId" element={editors[editor]()} />
        </Routes>
      </MemoryRouter>,
    )
    await screen.findByText('shop')
    const name = screen.getByText('Bracket')
    const button = screen.getByRole('button', { name: 'Rename document' })
    const undo = screen.getByRole('button', { name: 'Undo' })
    expect(follows(name, button)).toBe(true)
    expect(follows(button, undo)).toBe(true)
    expect(button.closest('.app-header')).not.toBeNull()
  })
})
