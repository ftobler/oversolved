// The editor-scope fatal in the page: a throw in the editor body leaves the
// shell (header, breadcrumb, the way out) standing and shows the one failure
// dialog. The boundary lives below the toolbar on purpose; a page-level
// boundary would have taken the title and the exit down with it.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import Part from '@/pages/Part'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: vi.fn().mockResolvedValue({ result: {}, bodies: {}, pick_bodies: {}, _build_state: null }),
}))

// The body throws; the shell around it does not.
vi.mock('@/pages/PartEditorPanel', () => ({
  default: function ExplodingPanel() {
    throw new Error('Icon is not defined')
  },
}))

describe('Part editor crash', () => {
  it('keeps the shell and shows the one failure dialog from a body throw', async () => {
    partDocStoreMock()
    render(
      <MemoryRouter initialEntries={['/workspaces/ws/entries/doc-1']}>
        <Routes>
          <Route path="/workspaces/:workspaceId/entries/:entryId" element={<Part />} />
          <Route path="/workspaces/:workspaceId" element={<div>WORKSPACE VIEW</div>} />
        </Routes>
      </MemoryRouter>,
      { wrapper: Wrapper },
    )

    expect(await screen.findByText('The part editor hit an error')).toBeInTheDocument()
    expect(screen.getByText('Icon is not defined')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reload editor' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download document' })).toBeInTheDocument()

    // The header and the trail are the shell the boundary deliberately left up.
    expect(screen.getByTitle('Workspaces')).toBeInTheDocument()
    expect(screen.getByText('TestDoc')).toBeInTheDocument()

    // The trail is a working way back, not decoration.
    const trail = screen.getAllByRole('link').find(link => link.getAttribute('href') === '/workspaces/ws')
    expect(trail).toBeDefined()
    fireEvent.click(trail!)
    expect(await screen.findByText('WORKSPACE VIEW')).toBeInTheDocument()
  })
})
