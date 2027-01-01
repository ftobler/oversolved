import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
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

function meta(id: string, name: string, extra: Partial<EntryMeta>): EntryMeta {
  return { id, path: `documents/${name}.yaml`, kind: 'document', name, rev: 1, updatedAt: 0, ...extra }
}

const entries: EntryMeta[] = [
  meta('p1', 'Bracket', { docKind: 'part' }),
  meta('d1', 'Layout', { docKind: 'drawing' }),
  meta('f1', 'shaft.step', { kind: 'file', fileKind: 'step', size: 1024 }),
]

function installSession() {
  const session = {
    workspace: 'ws',
    listEntries: vi.fn(async () => entries),
    savedRevs: vi.fn(async () => new Map<string, number>(entries.map(e => [e.id, e.rev ?? 0]))),
    readEntry: vi.fn(),
    writeEntry: vi.fn(),
    resolveFile: vi.fn(),
    referencesOf: vi.fn(async () => []),
    referenceEdges: vi.fn(async () => ({})),
  }
  useWorkspaceSessionStore.setState({ session: session as unknown as WorkspaceSession })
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
  storeMock.list.mockClear()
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
})
