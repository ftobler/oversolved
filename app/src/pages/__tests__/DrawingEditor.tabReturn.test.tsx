// A drawing is open, its part is edited and saved in another tab, the user comes
// back. Real IndexedDB; the other tab is an IdbCarrier, which writes the same
// rows without this tab hearing of it. The projection is a fixture.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { saveDrawingYaml } from '@/drawing/persist'
import { resetProjectionCacheConnection } from '@/drawing/projectionCache'
import type { ProjectionJob, ProjectionProjector } from '@/drawing/projectionHost'
import { useRefreshOnReturn } from '@/hooks/useRefreshOnReturn'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { ToastProvider } from '@/contexts/ToastContext'
import { resetWorkspaceIdb } from '@/workspace/__tests__/idbHarness'
import { IdbCarrier } from '@/workspace/idbCarrier'
import { createWorkspaceSession } from '@/workspace/session'
import { getWorkspaceStore } from '@/workspace/store'

const page = vi.hoisted(() => ({ session: null as DrawingSession | null }))

vi.mock('@/drawing/session', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/drawing/session')>()
  return {
    ...actual,
    openDrawingSession: (...args: Parameters<typeof actual.openDrawingSession>) => {
      const opened = actual.openDrawingSession(...args)
      if (opened.ok) page.session = opened.session
      return opened
    },
  }
})

import DrawingEditor from '@/pages/DrawingEditor'

const docWasm = loadDocWasmNode()
const fixture = readFileSync(resolve(process.cwd(), '../drawing-core/tests/fixtures/box-hole-front.dvp'))
const PART_TEXT = 'kind: part\nfeatures: []\n'

const projector = vi.fn<ProjectionProjector>(async (job: ProjectionJob) => ({
  projections: job.frames.map(() => new Uint8Array(fixture)),
  resolutions: job.anchors.map(anchor => ({
    ...(anchor.instance !== undefined && { instance: anchor.instance }),
    query: anchor.query,
    status: 'resolved' as const,
    minted: anchor.query,
  })),
  notes: [],
}))

const settle = async () => {
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise(done => setTimeout(done, 80)) })
}

const returnToTab = async () => {
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
  })
  await settle()
}

// WorkspacePage in small: it owns the hook, but gives the editor no projector.
function Page({ workspace }: { workspace: string }) {
  useRefreshOnReturn()
  return <DrawingEditor uuid={workspace} workspaceId={workspace} projector={projector} />
}

function drawingText(): string {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  opened.session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'plate', kind: 'part' },
    orientation: { named: 'front' }, at: [160, 180],
  })
  const text = saveDrawingYaml(opened.session.handle)
  opened.session.dispose()
  return text
}

let otherTab: IdbCarrier

async function savePartElsewhere(): Promise<void> {
  await otherTab.write({ id: 'plate', kind: 'document', docKind: 'part', name: 'Plate', text: `${PART_TEXT}# edit\n` })
  await otherTab.checkpoint()
}

beforeAll(() => { installDrawingWasm(docWasm) })

beforeEach(async () => {
  resetWorkspaceIdb()
  resetProjectionCacheConnection()
  projector.mockClear()
  const store = getWorkspaceStore()
  const { workspace } = await store.create('Sheet', { docKind: 'drawing', text: drawingText() })
  await store.addEntry(workspace, { id: 'plate', kind: 'document', docKind: 'part', name: 'Plate', text: PART_TEXT })
  await store.checkpoint(workspace)
  otherTab = new IdbCarrier(workspace)
  useWorkspaceSessionStore.setState({ session: createWorkspaceSession(workspace) })
  useUnsavedChangesStore.getState().setWorkspace(workspace)
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={[`/workspaces/${workspace}/entries/${workspace}`]}>
        <Routes>
          <Route path="/workspaces/:workspaceId/entries/:entryId" element={<Page workspace={workspace} />} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  )
  await waitFor(() => expect(projector).toHaveBeenCalledTimes(1), { timeout: 8000 })
  await settle()
  expect(projector).toHaveBeenCalledTimes(1)
}, 15000)

describe('DrawingEditor on a return to its tab', () => {
  it('projects a part again that was edited elsewhere, without an unsaved mark', async () => {
    await returnToTab()
    expect(projector).toHaveBeenCalledTimes(1)

    await savePartElsewhere()
    await returnToTab()
    expect(projector).toHaveBeenCalledTimes(2)
    expect(useUnsavedChangesStore.getState().dirty).toBe(false)
  })

  it('stays marked unsaved after a save from outside', async () => {
    act(() => {
      const result = page.session!.execute({
        type: 'add_note', id: 'n1', attach: { sheet: '@s1' }, at: [60, 30], text: 'NOTE', leader: { at: [0, 0] },
      })
      expect(result.ok).toBe(true)
    })
    await settle()
    expect(useUnsavedChangesStore.getState().dirty).toBe(true)

    await savePartElsewhere()
    await returnToTab()
    expect(projector).toHaveBeenCalledTimes(2)
    expect(useUnsavedChangesStore.getState().dirty).toBe(true)
  })
})
