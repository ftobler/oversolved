import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useEffect } from 'react'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate, useParams } from 'react-router-dom'
import type { EntryMeta } from '@/workspace/types'
import type { WorkspaceSession } from '@/workspace/session'
import { ToastProvider } from '@/contexts/ToastContext'

const storeMock = vi.hoisted(() => ({
  list: vi.fn(async () => [{
    workspace: 'ws', name: 'test', entryCount: 3, size: 2048, rev: 1,
    createdAt: 0, updatedAt: 0, coverEntry: 'p1',
  }]),
}))

vi.mock('@/workspace/store', () => ({ getWorkspaceStore: () => storeMock }))
vi.mock('@/hooks/usePreview', () => ({ usePreview: () => undefined }))

const previewMock = vi.hoisted(() => ({
  ensureHeadlessPreviews: vi.fn<(workspace: string, entries: EntryMeta[], session: WorkspaceSession) => Promise<void>>(
    async () => {},
  ),
  bumpHeadlessPreviewGeneration: vi.fn(),
}))

vi.mock('@/preview/ensureHeadlessPreview', () => ({
  ensureHeadlessPreviews: previewMock.ensureHeadlessPreviews,
  bumpHeadlessPreviewGeneration: previewMock.bumpHeadlessPreviewGeneration,
}))

import WorkspaceView from '@/pages/WorkspaceView'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { bumpWorkspaceStoreRevision } from '@/workspace/storeEvents'

function meta(id: string, name: string, extra: Partial<EntryMeta>): EntryMeta {
  return { id, path: `documents/${name}.yaml`, kind: 'document', name, rev: 1, updatedAt: 0, ...extra }
}

const entries: EntryMeta[] = [
  meta('p1', 'Bracket', { docKind: 'part' }),
  meta('d1', 'Layout', { docKind: 'drawing' }),
  meta('f1', 'shaft.step', { kind: 'file', fileKind: 'step', size: 1024 }),
]

function makeSession(all: EntryMeta[], workspace: string): WorkspaceSession {
  return {
    workspace,
    listEntries: vi.fn(async () => all),
    savedRevs: vi.fn(async () => new Map<string, number>(all.map(e => [e.id, e.rev ?? 0]))),
    readEntry: vi.fn(),
    writeEntry: vi.fn(),
    resolveFile: vi.fn(),
    referencesOf: vi.fn(async () => []),
    referenceEdges: vi.fn(async () => ({})),
  } as unknown as WorkspaceSession
}

function installSession(all: EntryMeta[] = entries, workspace = 'ws') {
  const session = makeSession(all, workspace)
  useWorkspaceSessionStore.setState({ session })
  return session
}

function renderView() {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/workspaces/ws']}>
        <Routes>
          <Route path="/workspaces/:workspaceId" element={<WorkspaceView />} />
          <Route path="/workspaces/:workspaceId/entries/:entryId" element={<div>EDITOR</div>} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  useWorkspaceSessionStore.setState({ session: null })
  useUnsavedChangesStore.getState().setDirty(false)
  useUnsavedChangesStore.getState().dismissConfirm()
  previewMock.ensureHeadlessPreviews.mockClear()
  previewMock.bumpHeadlessPreviewGeneration.mockClear()
  storeMock.list.mockReset()
  storeMock.list.mockResolvedValue([{
    workspace: 'ws', name: 'test', entryCount: 3, size: 2048, rev: 1,
    createdAt: 0, updatedAt: 0, coverEntry: 'p1',
  }])
})

describe('WorkspaceView headless previews', () => {
  it('queues missing previews once for the in-scope part row without opening an editor', async () => {
    const session = installSession()
    const { unmount } = renderView()

    await screen.findByText('Bracket')
    await waitFor(() => expect(previewMock.ensureHeadlessPreviews).toHaveBeenCalledTimes(1))
    const [workspace, rows, passedSession] = previewMock.ensureHeadlessPreviews.mock.calls[0]
    expect(workspace).toBe('ws')
    expect((rows as EntryMeta[]).map(row => row.id)).toEqual(['p1'])
    expect(passedSession).toBe(session)
    expect(screen.queryByText('EDITOR')).toBeNull()
    expect(screen.getByText('Bracket')).toBeInTheDocument()
    expect(screen.getByText('Layout')).toBeInTheDocument()
    expect(screen.getByText('shaft.step')).toBeInTheDocument()

    unmount()
    expect(previewMock.bumpHeadlessPreviewGeneration).toHaveBeenCalledWith('ws')
  })

  it('includes assembly rows in the preview batch', async () => {
    const rows = [
      meta('p1', 'Bracket', { docKind: 'part' }),
      meta('a1', 'Gearbox', { docKind: 'assembly' }),
      meta('d1', 'Layout', { docKind: 'drawing' }),
    ]
    const session = installSession(rows)
    renderView()

    await screen.findByText('Gearbox')
    await waitFor(() => expect(previewMock.ensureHeadlessPreviews).toHaveBeenCalledTimes(1))
    const [workspace, queued, passedSession] = previewMock.ensureHeadlessPreviews.mock.calls[0]
    expect(workspace).toBe('ws')
    expect((queued as EntryMeta[]).map(row => row.id)).toEqual(['p1', 'a1'])
    expect(passedSession).toBe(session)
  })

  it('does not queue again when a store revision reloads the rows', async () => {
    installSession()
    renderView()
    await screen.findByText('Bracket')
    await waitFor(() => expect(previewMock.ensureHeadlessPreviews).toHaveBeenCalledTimes(1))

    storeMock.list.mockClear()
    await act(async () => { bumpWorkspaceStoreRevision() })
    await waitFor(() => expect(storeMock.list).toHaveBeenCalled())
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(previewMock.ensureHeadlessPreviews).toHaveBeenCalledTimes(1)
  })

  it('bumps the old workspace and queues the new one on a workspace switch', async () => {
    const wsRows = [meta('p1', 'Bracket', { docKind: 'part' })]
    const ws2Rows = [meta('p2', 'Plate', { docKind: 'part' }), meta('a2', 'Housing', { docKind: 'assembly' })]
    const sessions: Record<string, WorkspaceSession> = {
      ws: makeSession(wsRows, 'ws'),
      ws2: makeSession(ws2Rows, 'ws2'),
    }
    const wsSummary = { workspace: 'ws', name: 'One', entryCount: 1, size: 1024, rev: 1, createdAt: 0, updatedAt: 0, coverEntry: 'p1' }
    const ws2Summary = { workspace: 'ws2', name: 'Two', entryCount: 2, size: 2048, rev: 1, createdAt: 0, updatedAt: 0, coverEntry: 'p2' }
    storeMock.list.mockImplementation(async () => [
      useWorkspaceSessionStore.getState().session?.workspace === 'ws2' ? ws2Summary : wsSummary,
    ])
    // The session store follows the route, like WorkspacePage does.
    function SessionBoundView() {
      const { workspaceId = 'ws' } = useParams<{ workspaceId: string }>()
      const session = sessions[workspaceId]
      useEffect(() => {
        useWorkspaceSessionStore.setState({ session })
      }, [session])
      return <WorkspaceView />
    }
    function SwitchButton() {
      const navigate = useNavigate()
      return <button onClick={() => navigate('/workspaces/ws2')}>switch</button>
    }
    render(
      <ToastProvider>
        <MemoryRouter initialEntries={['/workspaces/ws']}>
          <SwitchButton />
          <Routes>
            <Route path="/workspaces/:workspaceId" element={<SessionBoundView />} />
            <Route path="/workspaces/:workspaceId/entries/:entryId" element={<div>EDITOR</div>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>,
    )

    await screen.findByText('Bracket')
    await waitFor(() => expect(previewMock.ensureHeadlessPreviews).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByText('switch'))

    await screen.findByText('Housing')
    await waitFor(() => expect(previewMock.ensureHeadlessPreviews).toHaveBeenCalledTimes(2))
    expect(previewMock.bumpHeadlessPreviewGeneration).toHaveBeenCalledWith('ws')
    const [workspace, queued] = previewMock.ensureHeadlessPreviews.mock.calls[1]
    expect(workspace).toBe('ws2')
    expect((queued as EntryMeta[]).map(row => row.id)).toEqual(['p2', 'a2'])
    expect(screen.queryByText('EDITOR')).toBeNull()
  })
})
