// A workspace's entry orders: Date is newest change first with a stable
// tie-break; Custom follows the stored ids and reconciles a stale record
// against the live entries; a drop moves an entry within its group's slots of
// the one stored list and leaves every other entry where it was.
import { describe, it, expect } from 'vitest'
import { entryOrderKey, moveEntryInGroup, readEntryOrderIds, sortEntries } from '@/workspace/entryOrder'
import type { EntryMeta } from '@/workspace/types'

function entry(id: string, updatedAt?: number, name = id): EntryMeta {
  return { id, path: `${id}.json`, kind: 'document', name, docKind: 'part', updatedAt }
}

const ids = (list: EntryMeta[]) => list.map(item => item.id)

describe('entry order', () => {
  it('keys each workspace apart from the library tile order', () => {
    expect(entryOrderKey('ws1')).toBe('entry_order:ws1')
    expect(entryOrderKey('ws1')).not.toBe('workspace_order')
  })

  it('sorts Date newest first, undated last, ties by name', () => {
    const entries = [entry('a', 100), entry('b', 300), entry('c'), entry('d', 300, 'aaa')]
    expect(ids(sortEntries(entries, 'date', ['c', 'a']))).toEqual(['d', 'b', 'a', 'c'])
  })

  it('follows the stored ids in Custom and puts unknown entries after, newest first', () => {
    const entries = [entry('a', 1), entry('b', 2), entry('c', 3), entry('d', 4)]
    // 'gone' was deleted, 'b' is listed twice: both are dropped.
    expect(ids(sortEntries(entries, 'custom', ['c', 'gone', 'a', 'c']))).toEqual(['c', 'a', 'd', 'b'])
  })

  it('does not reorder the input list', () => {
    const entries = [entry('a', 1), entry('b', 2)]
    sortEntries(entries, 'date', [])
    expect(ids(entries)).toEqual(['a', 'b'])
  })

  it('reads an unreadable order as no order instead of failing the listing', async () => {
    // This environment has no IndexedDB, the harshest case of an unreadable row.
    await expect(readEntryOrderIds('ws1')).resolves.toEqual([])
  })

  it('moves an entry within its group and leaves the other entries in place', () => {
    // Parts p1..p3 interleaved with assemblies x1, x2 in the stored list.
    const full = ['p1', 'x1', 'p2', 'x2', 'p3']
    const parts = ['p1', 'p2', 'p3']
    expect(moveEntryInGroup(full, parts, 'p3', 0)).toEqual(['p3', 'x1', 'p1', 'x2', 'p2'])
    expect(moveEntryInGroup(full, parts, 'p1', 2)).toEqual(['p2', 'x1', 'p3', 'x2', 'p1'])
    // A drop on its own slot changes nothing.
    expect(moveEntryInGroup(full, parts, 'p2', 1)).toEqual(full)
  })
})
