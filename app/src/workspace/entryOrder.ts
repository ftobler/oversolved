// A workspace's custom entry order: one row per workspace in the same order
// store as the library's tile order, keyed `entry_order:<workspace>`. Like
// that one it is browser-local view state, not document data: it never enters
// the manifest or an export, a move is one write, and the entries' own rows
// (and the updatedAt the Date view sorts on) stay exactly as they were.
//
// The stored list may be stale (an entry added, deleted or moved to another
// workspace since); readers reconcile against the live entries every time.
import { STORE_WORKSPACE_ORDER, idbDeleteFrom, idbGetFrom, idbPutTo, idbUpdateFrom } from '@/persistence/idb'
import type { WorkspaceSort } from '@/adapters/preferences'
import type { EntryMeta } from './types'
import { moveInOrder } from './order'

const KEY_PREFIX = 'entry_order:'

interface EntryOrderRecord {
  key: string
  ids: string[]
}

export function entryOrderKey(workspace: string): string {
  return `${KEY_PREFIX}${workspace}`
}

// Never rejects: it is read beside the entry rows, and a view preference that
// cannot be read must not fail the whole listing. Unreadable is no order, which
// is what Custom shows for a workspace never reordered.
export async function readEntryOrderIds(workspace: string): Promise<string[]> {
  let record: EntryOrderRecord | undefined
  try {
    record = await idbGetFrom<EntryOrderRecord>(STORE_WORKSPACE_ORDER, entryOrderKey(workspace))
  } catch {
    return []
  }
  // A hand-edited record can carry anything; a malformed one is no order.
  if (!record || !Array.isArray(record.ids)) return []
  return record.ids.filter(id => typeof id === 'string')
}

export async function writeEntryOrderIds(workspace: string, ids: readonly string[]): Promise<void> {
  await idbPutTo<EntryOrderRecord>(STORE_WORKSPACE_ORDER, { key: entryOrderKey(workspace), ids: [...ids] })
}

export async function removeEntryOrder(workspace: string): Promise<void> {
  await idbDeleteFrom(STORE_WORKSPACE_ORDER, entryOrderKey(workspace))
}

// Forget purged entries. A workspace never reordered has no row and gets none.
export async function dropFromEntryOrder(workspace: string, ids: readonly string[]): Promise<void> {
  await idbUpdateFrom<EntryOrderRecord>(
    [STORE_WORKSPACE_ORDER],
    STORE_WORKSPACE_ORDER,
    entryOrderKey(workspace),
    record => record && Array.isArray(record.ids)
      ? { ...record, ids: record.ids.filter(id => !ids.includes(id)) }
      : undefined,
  )
}

function byName(a: EntryMeta, b: EntryMeta): number {
  return a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

// Newest change first; an entry without a timestamp (a carrier that keeps
// none) sorts last, and equal times fall back to the name so the result never
// depends on the store's read order.
function byDate(a: EntryMeta, b: EntryMeta): number {
  return (b.updatedAt ?? -1) - (a.updatedAt ?? -1) || byName(a, b)
}

/**
 * The entries in display order. Custom puts the stored ids first in their
 * stored order; an entry the record does not know yet (new, or moved in)
 * follows them, newest first, so it lands where Date would have shown it among
 * the other unplaced ones.
 */
export function sortEntries(
  entries: readonly EntryMeta[],
  mode: WorkspaceSort,
  storedIds: readonly string[],
): EntryMeta[] {
  if (mode === 'date') return [...entries].sort(byDate)
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  const seen = new Set<string>()
  const out: EntryMeta[] = []
  for (const id of storedIds) {
    const entry = byId.get(id)
    if (!entry || seen.has(id)) continue
    seen.add(id)
    out.push(entry)
  }
  out.push(...entries.filter(entry => !seen.has(entry.id)).sort(byDate))
  return out
}

/**
 * The full custom order after moving `id` to `toIndex` within its group.
 * Entries are shown in groups (parts, assemblies, ...) cut from the one
 * stored list, so a move only reorders the group's own slots in that list:
 * every other entry keeps its position. `toIndex` counts the group's other
 * members, which is what a row drop computes.
 */
export function moveEntryInGroup(
  fullIds: readonly string[],
  groupIds: readonly string[],
  id: string,
  toIndex: number,
): string[] {
  const members = new Set(groupIds)
  const reordered = moveInOrder(fullIds.filter(entry => members.has(entry)), id, toIndex)
  let next = 0
  return fullIds.map(entry => (members.has(entry) ? reordered[next++] : entry))
}
