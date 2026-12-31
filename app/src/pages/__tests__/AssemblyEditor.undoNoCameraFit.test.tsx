// Undo/redo must never move the assembly camera, mirroring the part editor's
// command path: every undo/redo disarms the viewport's pending load fit before
// the document swap and its re-solve, even when the stack is empty.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { forwardRef, useImperativeHandle, type ReactNode } from 'react'
import { act } from '@testing-library/react'

const h = vi.hoisted(() => ({
  loadContent: 'kind: assembly\nfeatures: []',
  list: [] as Array<{ uuid: string; name: string; kind?: string; meta?: { rev: number } }>,
  cancelPendingFit: vi.fn(),
  homeView: vi.fn(),
  solveAssemblyViaWorker: vi.fn(),
}))

vi.mock('react-router-dom', () => ({
  useLocation: () => ({ pathname: '/workspaces/ws/entries/test-uuid' }),
  useParams: () => ({ workspaceId: 'ws', entryId: 'test-uuid' }),
  useNavigate: () => vi.fn(),
  useHref: (to: string) => to,
  Link: ({ to, children, ...props }: { to: string; children?: ReactNode }) =>
    <a href={to} {...props}>{children}</a>,
}))
vi.mock('@/adapters/backend', () => ({
  backendBundle: {
    documents: {
      load: vi.fn(async (id: string) => ({
        content: id === 'asm-1' ? h.loadContent : 'features: []',
        name: id === 'asm-1' ? 'My Assembly' : 'Bracket',
      })),
      list: vi.fn(async () => h.list),
      save: vi.fn(),
      thumbnailUrl: () => null,
    },
    cloudDocuments: null,
  },
}))
vi.mock('@/components/Viewport/AssemblyViewport', () => ({
  default: forwardRef((_props, ref) => {
    useImperativeHandle(ref, () => ({
      captureScreenshotForSaving: async () => null,
      whenFramed: (onFramed: () => void) => { onFramed() },
      cancelPendingFit: h.cancelPendingFit,
      cancelGesture: vi.fn(),
      homeView: h.homeView,
      partsCentre: () => null,
      shiftToCursor: () => null,
    }))
    return <div data-testid="assembly-viewport" />
  }),
}))
vi.mock('@/kernel/worker/anchorSolverClient', () => ({
  solveAssemblyViaWorker: h.solveAssemblyViaWorker,
  setRelayHandlers: vi.fn(),
  clearRelayHandlers: vi.fn(),
}))
vi.mock('@/kernel/worker/solverClient', () => ({
  buildBundleViaWorker: vi.fn(),
  exportAssemblyViaWorker: vi.fn(),
}))
vi.mock('@/persistence/previewStore', () => ({
  getPreviewStore: () => ({ put: vi.fn(), get: vi.fn(), remove: vi.fn() }),
}))
vi.mock('@/hooks/usePreview', () => ({ usePreview: () => undefined }))

import { executeCommand } from '@/hooks/commandRegistry'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { tick, renderEditor, installSessionFromList, insertPart } from './AssemblyEditor.harness'

describe('AssemblyEditor - undo/redo never move the camera', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.loadContent = 'kind: assembly\nfeatures: []'
    h.list = [
      { uuid: 'part-1', name: 'Bracket', kind: 'part', meta: { rev: 5 } },
    ]
    h.solveAssemblyViaWorker.mockResolvedValue({ payload: { transforms: {}, bodies: {} } })
    useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
    useAssemblyStore.getState().resetTransientAssemblyState()
    useAssemblyStore.setState({ editingSubject: { kind: 'none' } })
    installSessionFromList(h)
  })

  it('disarms any pending fit on undo/redo and never home-fits', async () => {
    renderEditor()
    await tick()
    await tick()

    act(() => {
      executeCommand('undo')
      executeCommand('redo')
    })

    expect(h.cancelPendingFit).toHaveBeenCalledTimes(2)
    expect(h.homeView).not.toHaveBeenCalled()
  })

  it('disarms the fit when the undo actually restores a different document', async () => {
    renderEditor()
    await tick()
    await tick()
    await insertPart('Bracket')
    expect(useAssemblyStore.getState().undoStack).toHaveLength(1)
    h.cancelPendingFit.mockClear()

    await act(async () => { executeCommand('undo') })
    await tick()

    expect(useAssemblyStore.getState().undoStack).toHaveLength(0)
    expect(h.cancelPendingFit).toHaveBeenCalledTimes(1)
    expect(h.homeView).not.toHaveBeenCalled()
  })
})
