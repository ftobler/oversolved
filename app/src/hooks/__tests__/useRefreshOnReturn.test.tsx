import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { StrictMode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { useRefreshOnReturn } from '@/hooks/useRefreshOnReturn'
import { clearWorkerFileIds, fileIdsMissingFromWorker, markFilesSent } from '@/kernel/worker/workerFiles'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { resetWorkspaceIdb } from '@/workspace/__tests__/idbHarness'
import { IdbCarrier } from '@/workspace/idbCarrier'
import { createWorkspaceSession, type WorkspaceSession } from '@/workspace/session'
import { IdbWorkspaceStore } from '@/workspace/store'
import { bumpWorkspaceStoreRevision, subscribeWorkspaceStore, workspaceStoreRevision } from '@/workspace/storeEvents'
import type { EntryMeta } from '@/workspace/types'

// The other tab is an IdbCarrier of its own: it writes the same IndexedDB rows
// and, like a real second tab, never reaches this tab's revision counter.

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
const focus = () => { window.dispatchEvent(new Event('focus')) }
const becomeVisible = () => { document.dispatchEvent(new Event('visibilitychange')) }
const returnToTab = async () => {
  act(() => { becomeVisible(); focus() })
  await settle()
}

const PART = { kind: 'document' as const, docKind: 'part' }

let unmount: (() => void) | undefined

afterEach(() => {
  unmount?.()
  unmount = undefined
  useWorkspaceSessionStore.setState({ session: null })
  vi.restoreAllMocks()
})

async function mountOn(session: WorkspaceSession): Promise<void> {
  useWorkspaceSessionStore.setState({ session })
  unmount = renderHook(() => useRefreshOnReturn(), { wrapper: StrictMode }).unmount
  await settle()
}

describe('a return to a tab whose workspace is in IndexedDB', () => {
  let store: IdbWorkspaceStore
  let workspace: string
  let otherTab: IdbCarrier
  let session: WorkspaceSession

  beforeEach(async () => {
    resetWorkspaceIdb()
    clearWorkerFileIds()
    store = new IdbWorkspaceStore()
    workspace = (await store.create('Shop', { docKind: 'part', text: 'kind: part\n' })).workspace
    await store.addEntry(workspace, { ...PART, id: 'plate', name: 'Plate', text: 'kind: part\n' })
    otherTab = new IdbCarrier(workspace)
    session = createWorkspaceSession(workspace, store)
  })

  it.each<[string, () => Promise<unknown>]>([
    ['an edit', () => otherTab.write({ ...PART, id: 'plate', name: 'Plate', text: 'kind: part\n# edit\n' })],
    ['a rename', () => otherTab.write({ ...PART, id: 'plate', name: 'Cover plate', text: 'kind: part\n' })],
    ['a trashed entry', () => otherTab.remove('plate')],
    ['an added entry', () => otherTab.add({ ...PART, id: 'bolt', name: 'Bolt', text: 'kind: part\n' })],
  ])('moves the counter once for %s made elsewhere', async (_what, change) => {
    await mountOn(session)
    const before = workspaceStoreRevision()

    await change()
    expect(workspaceStoreRevision()).toBe(before)

    await returnToTab()
    expect(workspaceStoreRevision()).toBe(before + 1)

    await returnToTab()
    expect(workspaceStoreRevision()).toBe(before + 1)
  })

  it('sees an entry restored from the trash and one purged from it', async () => {
    await store.removeEntry(workspace, 'plate')
    await mountOn(session)
    const before = workspaceStoreRevision()

    await otherTab.restore('plate')
    await returnToTab()
    expect(workspaceStoreRevision()).toBe(before + 1)

    await otherTab.remove('plate')
    await otherTab.purge(['plate'])
    await returnToTab()
    expect(workspaceStoreRevision()).toBe(before + 2)
  })

  it('moves nothing when nothing changed, the first list included', async () => {
    const before = workspaceStoreRevision()
    await mountOn(session)
    await returnToTab()
    expect(workspaceStoreRevision()).toBe(before)
  })

  it('does not count this tab\'s own save as foreign', async () => {
    await mountOn(session)
    await store.saveEntry(workspace, { ...PART, id: 'plate', name: 'Plate', text: 'kind: part\n# mine\n' })
    await settle()
    const saved = workspaceStoreRevision()

    await returnToTab()
    expect(workspaceStoreRevision()).toBe(saved)
  })

  it('does not count its own save as foreign when the return comes in right behind it', async () => {
    await mountOn(session)
    const before = workspaceStoreRevision()
    await act(async () => {
      await store.saveEntry(workspace, { ...PART, id: 'plate', name: 'Plate', text: 'kind: part\n# mine\n' })
      focus()
    })
    await settle()
    expect(workspaceStoreRevision()).toBe(before + 1)
  })

  it('names the move as foreign, so a listener can tell it from an own write', async () => {
    await mountOn(session)
    const origins: unknown[] = []
    const unsubscribe = subscribeWorkspaceStore(origin => { origins.push(origin) })
    await otherTab.remove('plate')
    await returnToTab()
    await store.renameEntry(workspace, workspace, 'Shop floor')
    unsubscribe()
    expect(origins).toEqual(['foreign', 'own'])
  })

  // The solver worker keeps a file's bytes by id, and a replaced file keeps its
  // id: without the drop a re-solve would rebuild from the old bytes.
  it('makes the solver worker read a file again that was replaced elsewhere', async () => {
    const file = { kind: 'file' as const, mime: 'application/step' }
    await store.addEntry(workspace, { ...file, id: 'shaft', name: 'shaft.step', bytes: new Uint8Array([1]) })
    await store.addEntry(workspace, { ...file, id: 'nut', name: 'nut.step', bytes: new Uint8Array([1]) })
    await mountOn(session)
    markFilesSent({ shaft: new Uint8Array([1]), nut: new Uint8Array([1]) })

    await otherTab.write({ ...file, id: 'shaft', name: 'shaft.step', bytes: new Uint8Array([2]) })
    await returnToTab()

    expect(fileIdsMissingFromWorker(['shaft', 'nut'])).toEqual(['shaft'])
  })

  // The worker outlives the workspace page, so what it holds may be older than
  // anything this visit has listed.
  it('trusts no file the worker got before the workspace was opened', async () => {
    await mountOn(session)
    markFilesSent({ shaft: new Uint8Array([1]) })
    unmount?.()

    vi.spyOn(session, 'listEntries').mockRejectedValue(new Error('blocked'))
    await mountOn(session)
    expect(fileIdsMissingFromWorker(['shaft'])).toEqual(['shaft'])
  })

  it('trusts no file sent before the first list that could be read', async () => {
    const list = vi.spyOn(session, 'listEntries').mockRejectedValue(new Error('blocked'))
    await mountOn(session)
    markFilesSent({ shaft: new Uint8Array([1]) })
    list.mockRestore()
    await returnToTab()
    expect(fileIdsMissingFromWorker(['shaft'])).toEqual(['shaft'])
  })
})

describe('the reads behind a return', () => {
  let reads: Array<{ resolve: (rows: EntryMeta[]) => void; reject: (reason: Error) => void }>
  let listEntries: ReturnType<typeof vi.fn>

  const row = (rev: number): EntryMeta => ({
    id: 'plate', path: 'documents/Plate.yaml', kind: 'document', name: 'Plate', docKind: 'part', rev, contentHash: `h${rev}`,
  })
  const answer = (index: number, rev: number) => act(async () => { reads[index].resolve([row(rev)]) })
  const lastRead = () => reads.length - 1

  beforeEach(() => {
    reads = []
    listEntries = vi.fn(() => new Promise<EntryMeta[]>((resolve, reject) => { reads.push({ resolve, reject }) }))
  })

  async function open(): Promise<void> {
    await mountOn({ workspace: 'ws', listEntries } as unknown as WorkspaceSession)
    await answer(lastRead(), 1)
    listEntries.mockClear()
  }

  it('runs one check when visibility and focus fire together', async () => {
    await open()
    await act(async () => { becomeVisible(); focus() })
    expect(listEntries).toHaveBeenCalledTimes(1)
    expect(listEntries).toHaveBeenCalledWith({ includeTrashed: true })
  })

  it('does not look while the tab is going away', async () => {
    await open()
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await act(async () => { becomeVisible() })
    expect(listEntries).not.toHaveBeenCalled()
  })

  it('keeps quiet on a failed read and tries again on the next return', async () => {
    await open()
    const before = workspaceStoreRevision()

    await act(async () => { focus() })
    await act(async () => { reads[lastRead()].reject(new Error('blocked')) })
    expect(workspaceStoreRevision()).toBe(before)

    await act(async () => { focus() })
    await answer(lastRead(), 2)
    expect(workspaceStoreRevision()).toBe(before + 1)
  })

  it('waits for the first list before it compares', async () => {
    await mountOn({ workspace: 'ws', listEntries } as unknown as WorkspaceSession)
    const before = workspaceStoreRevision()
    const first = lastRead()

    await act(async () => { focus() })
    expect(lastRead()).toBe(first)
    await answer(first, 1)
    await answer(lastRead(), 1)
    expect(lastRead()).toBe(first + 1)
    expect(workspaceStoreRevision()).toBe(before)
  })

  // The list was asked for before the write landed or after, nobody can tell;
  // the write's own move already made every view read again.
  it('drops a check this tab\'s own write overtook', async () => {
    await open()
    await act(async () => { focus() })
    const check = lastRead()
    act(() => { bumpWorkspaceStoreRevision() })
    const before = workspaceStoreRevision()

    await answer(check, 2)
    await answer(lastRead(), 2)
    expect(workspaceStoreRevision()).toBe(before)

    await act(async () => { focus() })
    await answer(lastRead(), 2)
    expect(workspaceStoreRevision()).toBe(before)
  })

  it('forgets a check whose workspace was closed meanwhile', async () => {
    await open()
    const before = workspaceStoreRevision()
    await act(async () => { focus() })
    act(() => { useWorkspaceSessionStore.setState({ session: null }) })
    await answer(lastRead(), 2)
    await act(async () => { focus() })
    expect(workspaceStoreRevision()).toBe(before)
    expect(listEntries).toHaveBeenCalledTimes(1)
  })

  it('stops listening once unmounted', async () => {
    await open()
    unmount?.()
    await act(async () => { focus(); becomeVisible() })
    act(() => { bumpWorkspaceStoreRevision() })
    expect(listEntries).not.toHaveBeenCalled()
  })
})
