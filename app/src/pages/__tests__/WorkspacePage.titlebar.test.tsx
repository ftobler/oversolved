// The workspace view carries its own titlebar, the way the library does, so
// the workspace page must not wrap it in a second one. The app header owns the
// unsaved-changes dialog, Ctrl+S and the header mount of the bug report card;
// two of them would mount each of those twice.
import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { resetWorkspaceIdb } from '@/workspace/__tests__/idbHarness'
import { getWorkspaceStore } from '@/workspace/store'
import { useRecoveryStore } from '@/stores/recoveryStore'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'

import WorkspacePage from '@/pages/WorkspacePage'

function renderWorkspaceRoute(workspace: string) {
  return render(
    <MemoryRouter initialEntries={[`/workspaces/${workspace}`]}>
      <Routes>
        <Route path="/workspaces/:workspaceId" element={<WorkspacePage />} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  resetWorkspaceIdb()
  localStorage.clear()
  useRecoveryStore.getState().reset()
  useUnsavedChangesStore.getState().dismissConfirm()
  useUnsavedChangesStore.getState().setWorkspace(null)
})

describe('WorkspacePage workspace titlebar', () => {
  it('mounts exactly one header, holding the trail and the entry order toggle', async () => {
    const { workspace } = await getWorkspaceStore().create('Shop', { docKind: 'part' })
    renderWorkspaceRoute(workspace)
    // The identity card's count is painted by the same load that renders the
    // rows, so waiting for it reads the landmark count from the final shape.
    await screen.findByText('1 entry')

    const banners = screen.getAllByRole('banner')
    expect(banners).toHaveLength(1)
    expect(within(banners[0]).getByLabelText('Breadcrumb')).toHaveTextContent('Shop')
    expect(within(banners[0]).getByRole('group', { name: 'Entry order' })).toBeInTheDocument()
  })
})
