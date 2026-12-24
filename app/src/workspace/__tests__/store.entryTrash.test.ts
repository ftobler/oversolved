import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { STORE_WORKSPACE_ENTRIES, STORE_WORKSPACE_META, STORE_WORKSPACE_SAVED } from '@/persistence/idb'
import { getPreviewStore } from '@/persistence/previewStore'
import { IdbWorkspaceStore } from '../store'
import {
  IdbCarrier, readWorkspaceMeta, savedEntryRecords, workspaceEntryMetas, workspaceEntryRecords,
  writeWorkspaceMeta,
} from '../idbCarrier'
import { readEntryOrderIds, writeEntryOrderIds } from '../entryOrder'
import { EntryNotInTrashError, EntryReferencedError } from '../errors'
import { resetWorkspaceIdb } from './idbHarness'

// The trash inside one workspace: what comes back on a restore, and that a
// purge removes exactly the named rows. IndexedDB is the only copy there is, so
// everything a purge must NOT touch is compared row by row.

const partText = (fileId: string): string =>
  `kind: part\nfeatures:\n  - id: imp1\n    kind: import_step\n    file_id: ${fileId}\n`

const EMPTY_PART = 'kind: part\nfeatures: []\n'

const assemblyText = (...parts: string[]): string =>
  'kind: assembly\nfeatures:\n' + parts.map((id, i) =>
    `  - kind: part_instance\n    instance:\n      handle: h${i}\n      doc_id: ${id}\n      doc_rev: 1\n`).join('')

const bytes = (n: number) => new Uint8Array([n, n + 1, n + 2])

// gearbox uses plate and shaft, each of which imports its own STEP file. The
// workspace's first part and loose.step belong to nothing.
async function seed(store: IdbWorkspaceStore): Promise<string> {
  const { workspace } = await store.create('Bench', { docKind: 'part', text: EMPTY_PART })
  for (const [id, n] of [['plate.step', 1], ['shaft.step', 5], ['loose.step', 9]] as const) {
    await store.addEntry(workspace, { id, kind: 'file', name: id, mime: 'application/step', fileKind: 'step', bytes: bytes(n) })
  }
  await store.addEntry(workspace, { id: 'plate', kind: 'document', name: 'plate', docKind: 'part', text: partText('plate.step') })
  await store.addEntry(workspace, { id: 'shaft', kind: 'document', name: 'shaft', docKind: 'part', text: partText('shaft.step') })
  await store.addEntry(workspace, { id: 'gearbox', kind: 'document', name: 'gearbox', docKind: 'assembly', text: assemblyText('plate', 'shaft') })
  await store.checkpoint(workspace)
  return workspace
}

async function trashAll(store: IdbWorkspaceStore, workspace: string, ...ids: string[]): Promise<void> {
  for (const id of ids) await store.removeEntry(workspace, id)
}

const liveIds = async (store: IdbWorkspaceStore, workspace: string) =>
  (await store.listEntries(workspace)).map(entry => entry.id)

// Every row a workspace owns, for "nothing changed" and "only this changed".
const snapshot = async (workspace: string) => ({
  meta: await readWorkspaceMeta(workspace),
  working: await workspaceEntryRecords(workspace),
  mirror: await workspaceEntryMetas(workspace),
  saved: await savedEntryRecords(workspace),
  order: await readEntryOrderIds(workspace),
})

const originalPut = IDBObjectStore.prototype.put
const originalDelete = IDBObjectStore.prototype.delete

beforeEach(resetWorkspaceIdb)
afterEach(() => {
  IDBObjectStore.prototype.put = originalPut
  IDBObjectStore.prototype.delete = originalDelete
})

describe('listing the trash', () => {
  it('marks the trashed rows, and only those, in the one read', async () => {
    const store = new IdbWorkspaceStore()
    const workspace = await seed(store)
    await store.removeEntry(workspace, 'loose.step')

    const all = await store.listEntries(workspace, { includeTrashed: true })
    expect(all.filter(entry => entry.trashed).map(entry => entry.id)).toEqual(['loose.step'])
    expect(all).toHaveLength(7)
  })
})

describe('restoreEntry', () => {
  it('gives back the same id, name, text, bytes and references', async () => {
    const store = new IdbWorkspaceStore()
    const workspace = await seed(store)
    const plate = await store.readEntry(workspace, 'gearbox')
    const loose = await store.readEntry(workspace, 'loose.step')
    await trashAll(store, workspace, 'gearbox', 'loose.step')

    expect(await store.restoreEntry(workspace, 'gearbox')).toEqual(['gearbox'])
    expect(await store.restoreEntry(workspace, 'loose.step')).toEqual(['loose.step'])

    expect(await store.readEntry(workspace, 'gearbox')).toEqual(plate)
    expect(await store.readEntry(workspace, 'loose.step')).toEqual(loose)
    expect(await new IdbCarrier(workspace).referencesOf('gearbox')).toEqual(['plate', 'shaft'])
  })

  it('brings an assembly back with its parts and their STEP files, and leaves other trash alone', async () => {
    const store = new IdbWorkspaceStore()
    const workspace = await seed(store)
    await trashAll(store, workspace, 'gearbox', 'plate', 'plate.step', 'shaft', 'shaft.step', 'loose.step')

    const restored = await store.restoreEntry(workspace, 'gearbox')

    expect(restored[0]).toBe('gearbox')
    expect([...restored].sort()).toEqual(['gearbox', 'plate', 'plate.step', 'shaft', 'shaft.step'])
    expect((await readWorkspaceMeta(workspace))?.trash).toEqual(['loose.step'])
  })

  it('does not bring back what uses the item', async () => {
    const store = new IdbWorkspaceStore()
    const workspace = await seed(store)
    await trashAll(store, workspace, 'gearbox', 'plate', 'plate.step')

    expect(await store.restoreEntry(workspace, 'plate')).toEqual(['plate', 'plate.step'])
    expect((await readWorkspaceMeta(workspace))?.trash).toEqual(['gearbox'])
  })

  it('ends on a reference cycle', async () => {
    const store = new IdbWorkspaceStore()
    const workspace = await seed(store)
    await store.addEntry(workspace, { id: 'a', kind: 'document', name: 'a', docKind: 'assembly', text: assemblyText('b') })
    await store.addEntry(workspace, { id: 'b', kind: 'document', name: 'b', docKind: 'assembly', text: assemblyText('a') })
    await store.removeEntry(workspace, 'a', { force: true })
    await store.removeEntry(workspace, 'b', { force: true })

    expect(await store.restoreEntry(workspace, 'a')).toEqual(['a', 'b'])
  })

  it('changes nothing for an entry that is not in the trash', async () => {
    const store = new IdbWorkspaceStore()
    const workspace = await seed(store)
    await store.removeEntry(workspace, 'loose.step')
    const before = await snapshot(workspace)

    expect(await store.restoreEntry(workspace, 'plate')).toEqual([])
    expect(await snapshot(workspace)).toEqual(before)
  })
})

describe('purgeEntries', () => {
  it('removes the rows, edges, cover choice, order slot and preview of the named entries and nothing else', async () => {
    const store = new IdbWorkspaceStore()
    const workspace = await seed(store)
    const other = await seed(store)
    await store.setCover(workspace, 'gearbox')
    await writeEntryOrderIds(workspace, ['shaft', 'gearbox', 'plate'])
    await getPreviewStore().put(workspace, 'gearbox', 'gearbox-image')
    await getPreviewStore().put(workspace, 'plate', 'plate-image')
    await getPreviewStore().put(other, 'gearbox', 'other-image')
    await trashAll(store, workspace, 'gearbox', 'loose.step', 'shaft')
    await trashAll(store, other, 'gearbox')
    // A checkpoint with the items in the trash, so savedTrash names them too.
    await store.checkpoint(workspace)
    const before = await snapshot(workspace)
    const otherBefore = await snapshot(other)

    await store.purgeEntries(workspace, ['gearbox', 'loose.step'])

    const gone = new Set(['gearbox', 'loose.step'])
    const after = await snapshot(workspace)
    const kept = <T extends { id: string }>(rows: T[]) => rows.filter(row => !gone.has(row.id))
    expect(after.working).toEqual(kept(before.working))
    expect(after.mirror).toEqual(kept(before.mirror))
    expect(after.saved).toEqual(kept(before.saved))
    expect(after.meta?.trash).toEqual(['shaft'])
    expect(after.meta?.savedTrash).toEqual(['shaft'])
    expect(after.meta?.references).toEqual({ plate: ['plate.step'], shaft: ['shaft.step'] })
    expect(after.meta?.savedReferences).toEqual({ plate: ['plate.step'], shaft: ['shaft.step'] })
    expect(Object.keys(after.meta?.savedRevs ?? {}).sort()).toEqual(['plate', 'plate.step', 'shaft', 'shaft.step', workspace].sort())
    expect(after.meta?.cover).toBeUndefined()
    expect(after.order).toEqual(['shaft', 'plate'])
    expect(await getPreviewStore().get(workspace, 'gearbox')).toBeUndefined()
    expect(await getPreviewStore().get(workspace, 'plate')).toBe('plate-image')
    // The same ids in another workspace are other entries.
    expect(await snapshot(other)).toEqual(otherBefore)
    expect(await getPreviewStore().get(other, 'gearbox')).toBe('other-image')
  })

  it('stays gone after Discard, also when the last save still had the item live', async () => {
    const store = new IdbWorkspaceStore()
    const workspace = await seed(store)
    await trashAll(store, workspace, 'gearbox')
    await store.purgeEntries(workspace, ['gearbox'])

    await store.discard(workspace)

    expect((await store.listEntries(workspace, { includeTrashed: true })).map(entry => entry.id)).not.toContain('gearbox')
    expect(await liveIds(store, workspace)).toEqual(expect.arrayContaining(['plate', 'shaft', 'plate.step', 'shaft.step', 'loose.step']))
  })

  it('refuses a live entry, by name, and changes nothing', async () => {
    const store = new IdbWorkspaceStore()
    const workspace = await seed(store)
    await store.removeEntry(workspace, 'loose.step')
    const before = await snapshot(workspace)

    await expect(store.purgeEntries(workspace, ['loose.step', 'gearbox'])).rejects.toThrow('gearbox is not in the trash')
    expect(await snapshot(workspace)).toEqual(before)
  })

  it('refuses an entry a live one uses, names it, and changes nothing', async () => {
    const store = new IdbWorkspaceStore()
    const workspace = await seed(store)
    await store.removeEntry(workspace, 'loose.step')
    await store.removeEntry(workspace, 'plate', { force: true })
    const before = await snapshot(workspace)

    const refused = await store.purgeEntries(workspace, ['loose.step', 'plate']).catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(EntryReferencedError)
    expect((refused as EntryReferencedError).entry).toBe('plate')
    expect((refused as EntryReferencedError).referrers).toEqual([{ id: 'gearbox', name: 'gearbox' }])
    expect(await snapshot(workspace)).toEqual(before)
  })

  // Another tab can add a user of the item after the names were read. The edge
  // is in the meta row the deleting transaction reads, which is what decides.
  it.each(['references', 'savedReferences'] as const)('refuses an entry whose user in %s the name read did not see', async edges => {
    const store = new IdbWorkspaceStore()
    const workspace = await seed(store)
    await store.removeEntry(workspace, 'loose.step')
    const meta = (await readWorkspaceMeta(workspace))!
    await writeWorkspaceMeta({ ...meta, [edges]: { ...meta[edges], late: ['loose.step'] } })
    const before = await snapshot(workspace)

    const refused = await store.purgeEntries(workspace, ['loose.step']).catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(EntryReferencedError)
    expect((refused as EntryReferencedError).referrers).toEqual([{ id: 'late', name: 'Another item' }])
    expect(await snapshot(workspace)).toEqual(before)
  })

  it('says by type that an entry is not in the trash any more, for a restore and a purge', async () => {
    const store = new IdbWorkspaceStore()
    const workspace = await seed(store)
    await store.removeEntry(workspace, 'gearbox')
    await store.purgeEntries(workspace, ['gearbox'])

    for (const late of [store.restoreEntry(workspace, 'gearbox'), store.purgeEntries(workspace, ['gearbox'])]) {
      const refused = await late.catch((e: unknown) => e)
      expect(refused).toBeInstanceOf(EntryNotInTrashError)
      expect((refused as EntryNotInTrashError).entry).toBe('gearbox')
    }
  })

  it('refuses an entry a live one used at the last save, which Discard would bring back', async () => {
    const store = new IdbWorkspaceStore()
    const workspace = await seed(store)
    // An unsaved edit drops shaft from the assembly, so the delete is allowed.
    await store.writeEntry(workspace, { id: 'gearbox', kind: 'document', name: 'gearbox', docKind: 'assembly', text: assemblyText('plate') })
    await store.removeEntry(workspace, 'shaft')
    const before = await snapshot(workspace)

    await expect(store.purgeEntries(workspace, ['shaft'])).rejects.toBeInstanceOf(EntryReferencedError)
    expect(await snapshot(workspace)).toEqual(before)

    // The saved revision still resolves whole.
    await store.discard(workspace)
    expect(await new IdbCarrier(workspace).referencesOf('gearbox')).toEqual(['plate', 'shaft'])
    expect((await store.readEntry(workspace, 'shaft')).text).toBe(partText('shaft.step'))
  })

  // One failure per store, so each write of the unit is the one that breaks.
  it.each([
    ['a payload delete', 'delete', STORE_WORKSPACE_ENTRIES],
    ['a checkpoint delete', 'delete', STORE_WORKSPACE_SAVED],
    ['the final meta write', 'put', STORE_WORKSPACE_META],
  ] as const)('leaves everything as it was when %s fails', async (_what, method, failing) => {
    const store = new IdbWorkspaceStore()
    const workspace = await seed(store)
    await writeEntryOrderIds(workspace, ['gearbox', 'plate'])
    await getPreviewStore().put(workspace, 'gearbox', 'gearbox-image')
    await trashAll(store, workspace, 'gearbox', 'plate')
    const before = await snapshot(workspace)

    const original = method === 'put' ? originalPut : originalDelete
    let calls = 0
    const patched = function (this: IDBObjectStore, ...args: unknown[]) {
      // The second delete of the store, so a first one has already been issued.
      if (this.name === failing && ++calls === (method === 'put' ? 1 : 2)) throw new Error('injected failure')
      return (original as unknown as (...a: unknown[]) => IDBRequest).apply(this, args)
    }
    IDBObjectStore.prototype[method] = patched as never
    await expect(store.purgeEntries(workspace, ['gearbox', 'plate'])).rejects.toThrow('injected failure')
    IDBObjectStore.prototype[method] = original as never

    expect(await snapshot(workspace)).toEqual(before)
    expect(await getPreviewStore().get(workspace, 'gearbox')).toBe('gearbox-image')
    expect(await store.restoreEntry(workspace, 'gearbox')).toEqual(['gearbox', 'plate'])
  })

  it('drops the item from an export, which still carries a trashed one', async () => {
    const store = new IdbWorkspaceStore()
    const workspace = await seed(store)
    await trashAll(store, workspace, 'gearbox', 'loose.step')
    await store.purgeEntries(workspace, ['gearbox'])

    const paths = (await store.export(workspace)).map(file => file.path)
    expect(paths.some(path => path.includes('loose'))).toBe(true)
    expect(paths.some(path => path.includes('gearbox'))).toBe(false)
  })
})

describe('trashedUsersOf', () => {
  it('names the trashed entries that use one of the ids, apart from the ids themselves', async () => {
    const store = new IdbWorkspaceStore()
    const workspace = await seed(store)
    await trashAll(store, workspace, 'gearbox', 'plate', 'plate.step')

    expect(await store.trashedUsersOf(workspace, ['plate'])).toEqual([{ id: 'gearbox', name: 'gearbox' }])
    expect(await store.trashedUsersOf(workspace, ['gearbox', 'plate', 'plate.step'])).toEqual([])
  })
})
