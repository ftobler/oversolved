import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { resetWorkspaceIdb } from '@/workspace/__tests__/idbHarness'
import { IdbWorkspaceStore } from '@/workspace/store'
import { useRecoveryStore } from '@/stores/recoveryStore'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'

// A refused entry keeps the app header, so it is a wrong turn with a way back
// rather than a bare viewer holding the user in a corner, and an editor that
// unmounts into one lands somewhere its guarded links still exist. The brief
// loading branch while the entry kind resolves paints only the dark page: no
// header, no spinner and no text, which avoids a header swap when the editor
// mounts its own. The flag's own behaviour on unmount is the guard hook's, and
// is asserted in hooks/__tests__/useUnsavedChangesGuard.test.tsx.

vi.mock('@/pages/AssemblyEditor', () => ({
  default: function AssemblyEditorMock() {
    return <div>ASSEMBLY EDITOR</div>
  },
}))
vi.mock('@/pages/Part', () => ({
  default: function PartMock() {
    return <div>PART EDITOR</div>
  },
}))

const load = vi.fn()
vi.mock('@/adapters/backend', () => ({
  backendBundle: {
    get documents() { return { load } },
  },
}))

import WorkspacePage from '@/pages/WorkspacePage'

beforeEach(() => {
  resetWorkspaceIdb()
  act(() => { useRecoveryStore.getState().reset() })
  act(() => { useUnsavedChangesStore.getState().setDirty(false) })
  load.mockReset()
  load.mockImplementation(async () => ({ content: 'kind: part\n', name: 'Doc', kind: 'document', docKind: 'part' }))
})

afterEach(() => {
  act(() => { useRecoveryStore.getState().reset() })
})

function wrap(workspace: string, entry: string) {
  return render(
    <MemoryRouter initialEntries={[`/workspaces/${workspace}/entries/${entry}`]}>
      <Routes>
        <Route path="/workspaces/:workspaceId/entries/:entryId" element={<WorkspacePage />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('WorkspacePage exits from the entry route', () => {
  it('gives a refused entry the header rather than a bare viewer', async () => {
    const store = new IdbWorkspaceStore()
    const { workspace } = await store.create('Doc', { docKind: 'part' })
    load.mockImplementation(async () => ({ content: 'kind: spreadsheet\n', name: 'Mystery', kind: 'document', docKind: 'spreadsheet' }))

    wrap(workspace, 'mystery')

    // One document-scope refusal: the dialog carries the reason, the raw bytes
    // and the way back; the header behind it is what makes the way back real.
    expect(await screen.findByText('Could not open "Mystery"')).toBeInTheDocument()
    const raw = screen.getByLabelText('Raw document text') as HTMLTextAreaElement
    expect(raw.value).toBe('kind: spreadsheet\n')
    expect(screen.getByRole('button', { name: 'Back to documents' })).toBeInTheDocument()
    expect(screen.getByTitle('Workspaces')).toBeInTheDocument()
  })

  it('leaves the loading branch as a bare dark page', async () => {
    const store = new IdbWorkspaceStore()
    const { workspace } = await store.create('Doc', { docKind: 'part' })
    load.mockImplementation(() => new Promise(() => {}))  // never resolves

    const { container } = wrap(workspace, workspace)

    expect(container.querySelector('.document-viewer')).toBeInTheDocument()
    expect(screen.queryByTitle('Workspaces')).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.queryByText('PART EDITOR')).not.toBeInTheDocument()
  })
})
