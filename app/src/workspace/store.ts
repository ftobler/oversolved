// The app-facing workspace seam. Workspaces are rows in IndexedDB; each one's
// entries are handled by an IdbCarrier, so this class owns workspace identity
// and the library-level verbs and delegates the entry-level ones. It never
// re-implements tree logic: paths, trash and references go through the carrier,
// which composes C0's tree/manifest code.
//
// IndexedDB is the permanent store and the only one. A folder or a zip is where
// bytes come from (import) or go to (export), never a place a workspace lives,
// so nothing here binds one, fingerprints one or reconciles against one: the
// save writes the working copy and the checkpoint, and that is the whole of it.
//
// In C2 a workspace is degenerate: create mints one workspace and one document
// entry sharing a uuid, so one tile per document and the /documents/:uuid route
// are unchanged.
import { parse as parseYaml } from 'yaml'
import type { EntryMeta, SerializedFile, WorkspaceEntry, WorkspaceTree } from './types'
import {
  IdbCarrier,
  allWorkspaceEntryMetas,
  listWorkspaceMetas,
  metaWithoutEntries,
  moveEntryRows,
  purgeWorkspaceRows,
  readWorkspaceMeta,
  replaceWorkspaceRows,
  savedEntryRecords,
  workspaceEntryMetas,
  workspaceEntryRecords,
  writeWorkspaceMeta,
  type WorkspaceEntryMetaRecord,
  type WorkspaceEntryRecord,
  type WorkspaceMetaRecord,
} from './idbCarrier'
import { pathFor } from './paths'
import { resolveCoverEntry } from './cover'
import { serializeTree } from './serializer'
import { remapTree } from './import'
import { parseDocumentSpec, refsInSpec, type DocumentSpec } from './docRefs'
import { EntryMoveRefusedError, EntryReferencedError, type EntryReferrer } from './errors'
import { planEntryMove, sameMovePlan, type EntryMovePlan, type EntryMovePlanResult, type EntryMoveReport, type EntryMoveReportRow } from './entryMove'
import { canonicalizeReferences, referrersAmong } from './refs'
import { hashRecord } from './contentHash'
import { randomUuid } from '@/utils/randomUuid'
import { docLoadErrorMessage, loadDocText } from '@/persistence/docSchema'
import { getFileRegistry } from '@/persistence/fileRegistry'
import { getPreviewStore } from '@/persistence/previewStore'
import { copyPreview, copyWorkspacePreviews } from '@/persistence/previewStore/capture'
import { bumpWorkspaceStoreRevision } from './storeEvents'
import { seedName } from './nameCache'
import {
  appendWorkspaceOrder,
  moveWorkspaceOrder,
  readWorkspaceOrderIds,
  removeWorkspaceOrder,
  resolveCustomOrder,
} from './order'
import { dropFromEntryOrder, removeEntryOrder } from './entryOrder'

export interface WorkspaceSummary {
  workspace: string
  name: string
  docKind?: string  // the sole live document's open kind, for the picker
  entryCount: number
  // R1's derived size: the summed payload bytes of the live entries. Read from
  // the payload-free mirror, so the tile never opens a workspace to report it.
  size: number
  rev?: number  // the working copy's max revision, the tile's change ordinal
  // The entry whose preview stands for the workspace on the U1 tile: the user's
  // stored choice while it is live, otherwise the automatic pick (the newest
  // assembly, then the newest part, then the newest other document). Undefined
  // for an all-file workspace; A9 means the tile shows a placeholder until a save
  // has written a preview for it.
  coverEntry?: string
  // The stored choice, when it is the entry `coverEntry` resolved to. Present
  // only then, so a pressed toggle always names the row on screen.
  coverChoice?: string
  createdAt: number
  updatedAt: number
  trashedAt?: string
}

// The library listing options. Deliberately wider than the carrier's ListOptions
// (which only knows about trash), because the grid searches and sorts.
export interface ListOptions {
  search?: string
  // 'custom' is the browser's own order, stored as one id list; every other
  // sort stays in memory over the summaries.
  sort?: 'name' | 'modified' | 'modified_asc' | 'custom'
  includeTrashed?: boolean
}

export interface OpenWorkspace {
  tree: WorkspaceTree
  workingRev: number  // max entry rev in the working copy
  savedRev: number  // max entry rev at the last explicit save (0 if never)
  ahead: boolean  // workingRev > savedRev, U7's recovery input
  lastEditedAt: number
}

export interface WorkspaceStore {
  list(opts?: ListOptions): Promise<WorkspaceSummary[]>
  create(name: string, opts?: { docKind?: string; text?: string }): Promise<{ workspace: string }>
  open(workspace: string): Promise<OpenWorkspace>
  close(workspace: string): Promise<void>
  save(workspace: string, tree: WorkspaceTree): Promise<void>
  // One entry's explicit save: the record write, then the checkpoint. The
  // checkpoint adopts the working copy directly; a whole-tree save here would
  // re-read and diff every record to persist nothing new.
  saveEntry(workspace: string, entry: WorkspaceEntry): Promise<void>
  // An adopted bag's landing: the same write as save, named for the gesture
  // that performs it.
  land(workspace: string, tree: WorkspaceTree): Promise<void>
  // Adopt the working copy as the checkpoint (U7's Keep) and reset it to the
  // checkpoint (U7's Discard). Both are the explicit-save bookkeeping in C2.
  checkpoint(workspace: string): Promise<void>
  discard(workspace: string): Promise<void>
  rename(workspace: string, name: string): Promise<void>
  // Which entry's preview stands for the workspace. `null` returns to the
  // automatic pick. Workspace metadata, written at once and outside the
  // checkpoint, so it never lights the dirty dot and Discard does not revert it.
  setCover(workspace: string, entry: string | null): Promise<void>
  duplicate(workspace: string, name?: string): Promise<{ workspace: string; unparseable: string[] }>
  // The only reorder API: remove the workspace from the custom list, then put
  // it at `toIndex`. Does not touch any meta row, so Date order is unchanged.
  moveWorkspace(workspace: string, toIndex: number): Promise<void>
  trash(workspace: string): Promise<void>
  recover(workspace: string): Promise<void>
  purge(workspace: string): Promise<void>
  export(workspace: string): Promise<SerializedFile[]>

  listEntries(workspace: string, opts?: { includeTrashed?: boolean }): Promise<EntryMeta[]>
  readEntry(workspace: string, entry: string): Promise<WorkspaceEntry>
  writeEntry(workspace: string, entry: WorkspaceEntry): Promise<void>
  addEntry(workspace: string, entry: WorkspaceEntry): Promise<string>
  // A soft delete. Refuses (throws EntryReferencedError) when a live entry still
  // references this one, unless `force` is set. `force` is reserved for tests;
  // prune composes the guarded path and surfaces the refusal.
  removeEntry(workspace: string, entry: string, opts?: { force?: boolean }): Promise<void>
  // Out of the trash again, together with every trashed entry it references, all
  // levels down. Returns the restored ids, the entry first; empty when the entry
  // is live already. Throws EntryNotInTrashError when it was purged.
  restoreEntry(workspace: string, entry: string): Promise<string[]>
  // The other trashed entries that use one of these, which restored after a
  // purge would miss it. The purge confirmation names them.
  trashedUsersOf(workspace: string, entries: readonly string[]): Promise<EntryReferrer[]>
  // Delete trashed entries for good, all or none. Throws EntryNotInTrashError for
  // an entry that is not in the trash, and EntryReferencedError when a live entry uses one now or
  // did at the last save.
  purgeEntries(workspace: string, entries: readonly string[]): Promise<void>
  // Entry-level rename: a workspace holds many documents now, so the editor's
  // rename gesture names one entry, not the workspace. Path stays manifest-owned
  // (I3); only the display name changes until C4's tree re-parents it.
  renameEntry(workspace: string, entry: string, name: string): Promise<void>
  cloneEntry(workspace: string, entry: string, name?: string): Promise<string>
  // What moving `entry` from one workspace to another would carry, or why it
  // cannot: the dialog's confirm step reads this before anything is written.
  planMove(from: string, entry: string, to: string): Promise<EntryMovePlanResult>
  // Library management, like Duplicate and Delete: no document undo entry. The
  // entry keeps its id, an assembly's parts and every STEP file go with it (a
  // part another source entry still uses is copied), and the source drops the
  // moved rows for good rather than to its trash, since the data now lives in
  // the target. Throws EntryMoveRefusedError with the plan's reason. With
  // `confirmed` (the plan the user approved) it refuses a plan that has since
  // changed instead of moving a different list.
  moveEntry(from: string, entry: string, to: string, confirmed?: EntryMovePlan): Promise<EntryMoveReport>
}

export type { EntryMoveReport, EntryMoveReportRow }

export class IdbWorkspaceStore implements WorkspaceStore {
  private readonly carriers = new Map<string, IdbCarrier>()

  async list(opts: ListOptions = {}): Promise<WorkspaceSummary[]> {
    const metas = await listWorkspaceMetas()
    // The listing reads the payload-free entry mirror, grouped by workspace:
    // counts, cover entries and revs never need a document's text or a file's
    // bytes, so the grid never deserializes a payload just to draw a tile.
    const recordsByWorkspace = new Map<string, WorkspaceEntryMetaRecord[]>()
    for (const record of await allWorkspaceEntryMetas()) {
      const bucket = recordsByWorkspace.get(record.workspace)
      if (bucket) bucket.push(record)
      else recordsByWorkspace.set(record.workspace, [record])
    }
    const summaries: WorkspaceSummary[] = []
    for (const meta of metas) {
      if (!opts.includeTrashed && meta.trashedAt) continue
      const records = recordsByWorkspace.get(meta.workspace) ?? []
      const live = records.filter(record => !meta.trash.includes(record.id))
      const document = live.find(record => record.kind === 'document')
      const summary: WorkspaceSummary = {
        workspace: meta.workspace,
        name: meta.name,
        entryCount: live.length,
        size: live.reduce((sum, record) => sum + (record.size ?? 0), 0),
        rev: live.reduce((max, record) => Math.max(max, record.rev), 0),
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
      }
      if (document?.docKind !== undefined) summary.docKind = document.docKind
      const cover = resolveCoverEntry(meta, live)
      if (cover !== undefined) summary.coverEntry = cover
      if (cover !== undefined && cover === meta.cover) summary.coverChoice = cover
      if (meta.trashedAt !== undefined) summary.trashedAt = meta.trashedAt
      summaries.push(summary)
    }
    let filtered = summaries
    if (opts.search) {
      const needle = opts.search.toLowerCase()
      filtered = filtered.filter(summary => summary.name.toLowerCase().includes(needle))
    }
    if (opts.sort === 'custom') {
      // Trashed workspaces are filtered out of the view but keep their slot in
      // the stored list, so the index comes from the reconciled full order.
      const rank = new Map(resolveCustomOrder(await readWorkspaceOrderIds(), metas)
        .map((id, index) => [id, index]))
      filtered.sort((a, b) => (rank.get(a.workspace) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.workspace) ?? Number.MAX_SAFE_INTEGER))
    } else {
      filtered.sort((a, b) => {
        if (opts.sort === 'name') return a.name.localeCompare(b.name)
        if (opts.sort === 'modified_asc') return a.updatedAt - b.updatedAt
        return b.updatedAt - a.updatedAt
      })
    }
    // A library visit warms the crumb for every tile: whatever the user opens
    // next already has its name here, so the crumb never waits on a meta read.
    for (const summary of filtered) seedName(summary.workspace, summary.name)
    return filtered
  }

  // The degenerate workspace: one workspace row and one document entry under the
  // same uuid, so the tile id and the entry id stay the value every existing
  // route already addresses. The caller may supply a docKind; assembly seeding
  // stays the two-step save the documents page already does.
  async create(name: string, opts: { docKind?: string; text?: string } = {}): Promise<{ workspace: string }> {
    const workspace = randomUuid()
    const now = Date.now()
    const text = opts.text ?? ''
    const meta: WorkspaceMetaRecord = {
      workspace,
      name,
      createdAt: now,
      updatedAt: now,
      references: {},
      trash: [],
    }
    const record: WorkspaceEntryRecord = {
      workspace,
      id: workspace,
      path: pathFor('document', name, () => false),
      kind: 'document',
      name,
      text,
      rev: 1,
      contentHash: hashRecord({ kind: 'document', text }),
      updatedAt: now,
    }
    if (opts.docKind !== undefined) record.docKind = opts.docKind
    await replaceWorkspaceRows(workspace, meta, [record])
    // A brand-new workspace is not a recovery: seed the checkpoint with its
    // empty body so `open().ahead` is false until something edits it.
    await this.carrier(workspace).checkpoint()
    await appendWorkspaceOrder(workspace)
    // The editor's trail is the next thing the user sees after Create; the name
    // is in hand here, so seed it rather than let the crumb wait on a meta read.
    seedName(workspace, name)
    bumpWorkspaceStoreRevision()
    return { workspace }
  }

  async open(workspace: string): Promise<OpenWorkspace> {
    const carrier = this.carrier(workspace)
    const tree = await carrier.open()
    const workingRev = await carrier.maxWorkingRev()
    const savedRev = await carrier.maxSavedRev()
    return {
      tree,
      workingRev,
      savedRev,
      ahead: workingRev > savedRev,
      lastEditedAt: await carrier.lastEditedAt(),
    }
  }

  async close(workspace: string): Promise<void> {
    this.carriers.delete(workspace)
  }

  // The explicit save: the working-copy rows, then the checkpoint. There is one
  // boundary at which work can be lost, and this write is where it is crossed.
  async save(workspace: string, tree: WorkspaceTree): Promise<void> {
    const carrier = this.carrier(workspace)
    await carrier.save(tree)
    await carrier.checkpoint()
    bumpWorkspaceStoreRevision()
  }

  async saveEntry(workspace: string, entry: WorkspaceEntry): Promise<void> {
    await this.writeRecord(workspace, entry)
    await this.carrier(workspace).checkpoint()
    bumpWorkspaceStoreRevision()
  }

  // Adoption's landing. An import copies bytes in and forgets where they came
  // from, so this is the same write as save: the rows, then the checkpoint.
  async land(workspace: string, tree: WorkspaceTree): Promise<void> {
    await this.save(workspace, tree)
  }

  async checkpoint(workspace: string): Promise<void> {
    await this.carrier(workspace).checkpoint()
    bumpWorkspaceStoreRevision()
  }

  async discard(workspace: string): Promise<void> {
    await this.carrier(workspace).discard()
    bumpWorkspaceStoreRevision()
  }

  async rename(workspace: string, name: string): Promise<void> {
    const meta = await this.requireMeta(workspace)
    const carrier = this.carrier(workspace)
    const metas = await workspaceEntryMetas(workspace)
    // Degenerate case: the sole document shares the workspace's display name, so
    // rename it in step or the editor would keep the old name after open. Only
    // that one record is touched. The old body ran the whole-tree writer, which
    // cloned every entry payload of the workspace to rename one string. The path
    // is left as it is: it is display, and I3 addresses by id, so a rename must
    // not move an entry.
    if (metas.length === 1 && metas[0].kind === 'document') {
      const current = await carrier.read(metas[0].id)
      await this.writeRecord(workspace, { ...current, name })
    }
    await writeWorkspaceMeta({ ...meta, name, updatedAt: Date.now() })
    // A rename is the one write that changes a name, so overwrite the crumb's
    // copy here instead of leaving the old one until a read lands.
    seedName(workspace, name)
    bumpWorkspaceStoreRevision()
  }

  // The cover is chosen from the rows a document already has a thumbnail for, so
  // a file (or a trashed row) is refused by name rather than stored as a choice
  // that could only ever fall back.
  async setCover(workspace: string, entry: string | null): Promise<void> {
    const meta = await this.requireMeta(workspace)
    if (entry !== null) {
      const target = (await workspaceEntryMetas(workspace)).find(record => record.id === entry)
      if (target?.kind !== 'document' || meta.trash.includes(entry)) {
        throw new Error(`Entry has no cover preview: ${entry}`)
      }
    }
    const next = { ...meta, updatedAt: Date.now() }
    if (entry === null) delete next.cover
    else next.cover = entry
    await writeWorkspaceMeta(next)
    bumpWorkspaceStoreRevision()
  }

  // A whole-workspace copy under a fresh id. Entry ids are re-minted and the
  // internal reference edges and trash are remapped through the id map, so a
  // duplicated assembly still resolves its parts. The remap pass is import.ts's.
  async duplicate(workspace: string, name?: string): Promise<{ workspace: string; unparseable: string[] }> {
    const meta = await this.requireMeta(workspace)
    const carrier = this.carrier(workspace)
    const tree = await carrier.open()
    await materializeFiles(id => carrier.readPayload(id), tree)
    const nextWorkspace = randomUuid()
    const { tree: copy, idMap, unparseable } = remapTree(tree, {
      workspace: nextWorkspace,
      mintIds: true,
    })
    const now = Date.now()
    const records = treeRecords(nextWorkspace, copy, now)
    const nextMeta: WorkspaceMetaRecord = {
      workspace: nextWorkspace,
      name: name ?? `${meta.name} (copy)`,
      createdAt: now,
      updatedAt: now,
      references: copy.manifest.references,
      trash: copy.manifest.trash,
    }
    // The copy is the same documents under fresh ids, so its cover is whichever
    // row the remapped choice named.
    if (copy.manifest.cover !== undefined) nextMeta.cover = copy.manifest.cover
    await replaceWorkspaceRows(nextWorkspace, nextMeta, records)
    await this.carrier(nextWorkspace).checkpoint()
    // The copy is the same documents under fresh ids, so it looks like the
    // source from the first paint instead of a grid of placeholders. Files have
    // no preview; filtering them out keeps the batch to the rows that can have
    // one.
    const documentPreviews = new Map<string, string>()
    for (const [id, row] of Object.entries(tree.manifest.entries)) {
      if (row.kind !== 'document') continue
      const mapped = idMap.get(id)
      if (mapped !== undefined) documentPreviews.set(id, mapped)
    }
    await copyWorkspacePreviews(workspace, nextWorkspace, documentPreviews)
    await appendWorkspaceOrder(nextWorkspace)
    // The copy lands in the library and may be opened straight away; its
    // suggested name is already decided, so seed it.
    seedName(nextWorkspace, nextMeta.name)
    bumpWorkspaceStoreRevision()
    return { workspace: nextWorkspace, unparseable }
  }

  async moveWorkspace(workspace: string, toIndex: number): Promise<void> {
    await moveWorkspaceOrder(workspace, toIndex)
    bumpWorkspaceStoreRevision()
  }

  // Trashing a workspace is the library-level tombstone documents already use;
  // the rows and previews survive until purge.
  async trash(workspace: string): Promise<void> {
    const meta = await this.requireMeta(workspace)
    await writeWorkspaceMeta({ ...meta, trashedAt: new Date().toISOString(), updatedAt: Date.now() })
    bumpWorkspaceStoreRevision()
  }

  async recover(workspace: string): Promise<void> {
    const meta = await this.requireMeta(workspace)
    const next = { ...meta, updatedAt: Date.now() }
    delete next.trashedAt
    await writeWorkspaceMeta(next)
    bumpWorkspaceStoreRevision()
  }

  async purge(workspace: string): Promise<void> {
    await purgeWorkspaceRows(workspace)
    await removeWorkspaceOrder(workspace)
    await removeEntryOrder(workspace)
    this.carriers.delete(workspace)
    // Only this app's own rows. A workspace never held a handle to the user's
    // folder or zip, so there is nothing of theirs a purge could reach.
    await getPreviewStore().clearWorkspace(workspace)
    bumpWorkspaceStoreRevision()
  }

  async export(workspace: string): Promise<SerializedFile[]> {
    const carrier = this.carrier(workspace)
    const tree = await carrier.open()
    // The trash travels with the carrier, so materialize through the
    // trash-agnostic read: a trashed file still has to serialize its bytes.
    await materializeFiles(id => carrier.readPayload(id), tree)
    return serializeTree(tree)
  }

  async listEntries(workspace: string, opts: { includeTrashed?: boolean } = {}): Promise<EntryMeta[]> {
    return this.carrier(workspace).list({ includeTrashed: opts.includeTrashed })
  }

  async readEntry(workspace: string, entry: string): Promise<WorkspaceEntry> {
    return this.carrier(workspace).read(entry)
  }

  async writeEntry(workspace: string, entry: WorkspaceEntry): Promise<void> {
    await this.writeRecord(workspace, entry)
    bumpWorkspaceStoreRevision()
  }

  async addEntry(workspace: string, entry: WorkspaceEntry): Promise<string> {
    const carrier = this.carrier(workspace)
    const references = await this.adoptFiles(workspace, entry)
    if (references === null) await carrier.add(entry)
    else await carrier.addWithReferences(entry, references)
    bumpWorkspaceStoreRevision()
    return entry.id
  }

  async removeEntry(workspace: string, entry: string, opts: { force?: boolean } = {}): Promise<void> {
    if (!opts.force) {
      const carrier = this.carrier(workspace)
      const references = await carrier.referencesMap()
      // Only live entries block a delete. A referrer already in the trash keeps
      // its edge, but it is not live, so the part can still leave; restoring the
      // referrer later surfaces the missing part as a stale solve (fail loud).
      const liveNames = new Map((await carrier.list()).map(meta => [meta.id, meta.name]))
      const referrers = referrersAmong(liveNames, entry, references)
      if (referrers.length > 0) throw new EntryReferencedError(entry, referrers)
    }
    await this.carrier(workspace).remove(entry)
    bumpWorkspaceStoreRevision()
  }

  async restoreEntry(workspace: string, entry: string): Promise<string[]> {
    const restored = await this.carrier(workspace).restore(entry)
    bumpWorkspaceStoreRevision()
    return restored
  }

  async trashedUsersOf(workspace: string, entries: readonly string[]): Promise<EntryReferrer[]> {
    const meta = await this.requireMeta(workspace)
    const others = new Map((await workspaceEntryMetas(workspace))
      .filter(row => meta.trash.includes(row.id) && !entries.includes(row.id))
      .map(row => [row.id, row.name]))
    // The saved edges count too: Discard can bring such an entry back as it was
    // at the last save.
    const users = new Map(entries
      .flatMap(id => referrersAmong(others, id, meta.references, meta.savedReferences))
      .map(user => [user.id, user]))
    return [...users.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  async purgeEntries(workspace: string, entries: readonly string[]): Promise<void> {
    await this.carrier(workspace).purge(entries)
    // The entries are gone from here on. What is left of them is derived or view
    // state no reader can reach without the row, so failing to clear it must not
    // report the purge as failed.
    await Promise.allSettled([
      dropFromEntryOrder(workspace, entries),
      ...entries.map(id => getPreviewStore().remove(workspace, id)),
    ])
    bumpWorkspaceStoreRevision()
  }

  async renameEntry(workspace: string, entry: string, name: string): Promise<void> {
    const current = await this.readEntry(workspace, entry)
    await this.writeRecord(workspace, { ...current, name })
    bumpWorkspaceStoreRevision()
  }

  // Clone carries the source's outgoing reference edges, which are uuid to uuid
  // and do not need remapping: the cloned part still names the same STEP file.
  // The edges are derived from the clone's own text, so a stale source edge set
  // does not travel into the copy.
  async cloneEntry(workspace: string, entry: string, name?: string): Promise<string> {
    const carrier = this.carrier(workspace)
    // A clone reads its source document, so it crosses the same boundary as an
    // open: a document the loader refuses is refused here by field, instead of
    // being duplicated into a second copy that cannot open either. The source
    // row itself stays untouched and recoverable.
    const source = await this.readEntry(workspace, entry)
    if (source.kind === 'document') {
      if (source.docKind === 'drawing') {
        // A drawing is parsed and validated by the Rust engine when it opens;
        // the generic document loader is the part loader and would refuse its
        // stamped kind. Duplicating it only checks the one thing the row can
        // check without a Rust build: the payload still says it is a drawing.
        const problem = drawingCloneProblem(source.name, source.text ?? '')
        if (problem !== null) throw new Error(problem)
      } else {
        const loaded = loadDocText(source.text ?? '', source.docKind, { name: source.name })
        if (!loaded.ok) throw new Error(docLoadErrorMessage(loaded.error))
      }
    }
    const cloneId = await carrier.clone(entry, name)
    const clone = await carrier.read(cloneId)
    const references = await this.adoptFiles(workspace, clone)
    if (references !== null) await carrier.writeWithReferences(clone, references)
    // The clone row sits beside its source, so it should look like it.
    await copyPreview(workspace, entry, workspace, cloneId)
    bumpWorkspaceStoreRevision()
    return cloneId
  }

  async planMove(from: string, entry: string, to: string): Promise<EntryMovePlanResult> {
    if (from === to) return { ok: false, refused: 'The entry is already in this workspace.' }
    const sourceMeta = await this.requireMeta(from)
    const targetMeta = await this.requireMeta(to)
    if (targetMeta.trashedAt !== undefined) {
      return { ok: false, refused: `${targetMeta.name} is in the trash; recover it first.` }
    }
    return planEntryMove(
      {
        entries: await workspaceEntryMetas(from),
        trash: sourceMeta.trash,
        references: sourceMeta.references,
        savedReferences: sourceMeta.savedReferences,
      },
      entry,
      { name: targetMeta.name, entries: await workspaceEntryMetas(to), trash: targetMeta.trash },
    )
  }

  async moveEntry(from: string, entry: string, to: string, confirmed?: EntryMovePlan): Promise<EntryMoveReport> {
    const plan = await this.planMove(from, entry, to)
    if (!plan.ok) throw new EntryMoveRefusedError(plan.refused)
    // The user agreed to a list; a workspace that changed under the confirm
    // step must not move a different one.
    if (confirmed !== undefined && !sameMovePlan(plan, confirmed)) {
      throw new EntryMoveRefusedError('The workspace changed since the move was confirmed; pick the target again.')
    }
    const sourceMeta = await this.requireMeta(from)
    const targetMeta = await this.requireMeta(to)
    const present = new Set(plan.present)
    const written = [...plan.move, ...plan.copy].filter(id => !present.has(id))
    const working = new Map((await workspaceEntryRecords(from)).map(record => [record.id, record]))
    const saved = new Map((await savedEntryRecords(from)).map(record => [record.id, record]))
    // Paths are display and must be unique per workspace, so each row gets a
    // free one in the target; identity is the id, which does not change.
    const takenPaths = new Set((await workspaceEntryMetas(to)).map(meta => meta.path))
    const targetWorking: WorkspaceEntryRecord[] = []
    const targetSaved: WorkspaceEntryRecord[] = []
    for (const id of written) {
      const record = working.get(id)
      if (!record) throw new Error(`Entry not found: ${id}`)
      const path = pathFor(record.kind, record.name, candidate => takenPaths.has(candidate))
      takenPaths.add(path)
      // Revs and hashes travel unchanged, so a row that was ahead of its
      // checkpoint in the source is still ahead in the target, and one that was
      // saved is still saved: the move neither saves nor discards an edit.
      targetWorking.push({ ...record, workspace: to, path })
      const checkpoint = saved.get(id)
      if (checkpoint) targetSaved.push({ ...checkpoint, workspace: to, path })
    }
    const moved = new Set(plan.move)
    const now = Date.now()
    // The edges the target receives come from the source meta read above, the
    // one the plan was made from, so they describe exactly the rows that travel.
    // They are copied verbatim, dangling ones included: an edge to a row the
    // source could not resolve either is a legal format state, and the target
    // fails the same loud way the source would have.
    try {
      await this.writeMove(from, to, targetWorking, targetSaved, written, plan.move, sourceMeta, moved, now)
    } catch (err) {
      // A row the target gained after the plan was read refuses the whole unit
      // at its `add`; that is the plan's collision refusal, said by name.
      if (typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'ConstraintError') {
        throw new EntryMoveRefusedError(`${targetMeta.name} gained one of these entries since the move was planned; pick the target again.`)
      }
      throw err
    }
    // Previews are derived data and follow best-effort: the target rows look
    // like the source ones from the first paint, and the source forgets the
    // thumbnails of rows it no longer has.
    for (const id of written) {
      if (working.get(id)?.kind === 'document') await copyPreview(from, id, to, id)
    }
    for (const id of plan.move) {
      if (working.get(id)?.kind !== 'document') continue
      try {
        await getPreviewStore().remove(from, id)
      } catch {
        // A stale thumbnail under a row that no longer exists is never read.
      }
    }
    bumpWorkspaceStoreRevision()
    const row = (id: string): EntryMoveReportRow => {
      const record = working.get(id)
      return { id, name: record?.name ?? id, kind: record?.kind ?? 'document' }
    }
    return { target: targetMeta.name, moved: plan.move.map(row), copied: plan.copy.map(row) }
  }

  private async writeMove(
    from: string, to: string,
    targetWorking: WorkspaceEntryRecord[], targetSaved: WorkspaceEntryRecord[],
    written: string[], drop: string[], sourceMeta: WorkspaceMetaRecord, moved: Set<string>, now: number,
  ): Promise<void> {
    await moveEntryRows({
      from,
      to,
      working: targetWorking,
      saved: targetSaved,
      drop,
      editTarget: meta => {
        const next: WorkspaceMetaRecord = { ...meta, updatedAt: now }
        const references = { ...meta.references }
        for (const id of written) {
          const targets = sourceMeta.references[id]
          if (targets !== undefined) references[id] = [...targets]
        }
        next.references = canonicalizeReferences(references)
        if (meta.savedReferences !== undefined) {
          const savedReferences = { ...meta.savedReferences }
          for (const record of targetSaved) {
            const targets = sourceMeta.savedReferences?.[record.id]
            if (targets !== undefined) savedReferences[record.id] = [...targets]
          }
          next.savedReferences = canonicalizeReferences(savedReferences)
        }
        if (meta.savedRevs !== undefined) {
          const savedRevs = { ...meta.savedRevs }
          for (const record of targetSaved) savedRevs[record.id] = record.rev
          next.savedRevs = savedRevs
        }
        return next
      },
      editSource: meta => metaWithoutEntries(meta, moved, now),
    })
  }

  private carrier(workspace: string): IdbCarrier {
    let carrier = this.carriers.get(workspace)
    if (!carrier) {
      carrier = new IdbCarrier(workspace)
      this.carriers.set(workspace, carrier)
    }
    return carrier
  }

  // Membership write-through and the edge set the document's text implies. One
  // refsInSpec read is the only source: any file id REF_FIELDS finds on an
  // import_step feature is copied from C1's flat registry into the workspace
  // under the same id, and every document id it names (part_instance.doc_id,
  // base_view.source.doc_id) is a document-to-document edge. The edges are
  // returned rather than written, so the caller lands them in the same
  // transaction as the text they describe; an edit or undo that removes a
  // reference then removes the edge with the write that stored it. A text that
  // does not parse contributes no edges, which clears stale ones on that write.
  // Null when the entry carries no document text, which is a plain record write
  // with nothing to reconcile.
  private async adoptFiles(workspace: string, entry: WorkspaceEntry): Promise<string[] | null> {
    if (entry.kind !== 'document' || entry.text === undefined) return null
    const spec = parseDocumentSpec(entry.text)
    const carrier = this.carrier(workspace)
    const desired = new Set<string>()
    if (spec) {
      const refs = refsInSpec(spec)
      for (const id of refs.documents) desired.add(id)
      for (const id of refs.files) {
        if (await carrier.hasEntry(id)) {
          // A file ref naming a document entry is malformed; do not record it
          // as a file edge or shadow the document with an adopted file.
          let existing: WorkspaceEntry | undefined
          try {
            existing = await carrier.readPayload(id)
          } catch {
            existing = undefined
          }
          if (existing?.kind === 'file') desired.add(id)
          continue
        }
        const file = await getFileRegistry().get(id)
        if (!file) continue  // the kernel owns the loud missing-reference error
        await carrier.add({
          id: file.id,
          kind: 'file',
          name: file.name,
          mime: file.mime,
          fileKind: file.kind,
          bytes: new Uint8Array(file.bytes),
        })
        desired.add(id)
      }
    }
    return [...desired].sort()
  }

  // The record write both entry paths share, without the store revision bump so
  // a save can bump once after its checkpoint lands.
  private async writeRecord(workspace: string, entry: WorkspaceEntry): Promise<void> {
    const carrier = this.carrier(workspace)
    const references = await this.adoptFiles(workspace, entry)
    if (references === null) await carrier.write(entry)
    else await carrier.writeWithReferences(entry, references)
  }

  private async requireMeta(workspace: string): Promise<WorkspaceMetaRecord> {
    const meta = await readWorkspaceMeta(workspace)
    if (!meta) throw new Error(`Workspace not found: ${workspace}`)
    return meta
  }
}

// The working-copy rows a whole tree writes, one per manifest entry. Every
// payload must already be materialized: a document without text or a file
// without bytes is a broken tree, not one to write half of.
function treeRecords(workspace: string, tree: WorkspaceTree, now: number): WorkspaceEntryRecord[] {
  const records: WorkspaceEntryRecord[] = []
  for (const [id, row] of Object.entries(tree.manifest.entries)) {
    const content = tree.contents.get(id)
    const record: WorkspaceEntryRecord = {
      workspace,
      id,
      path: row.path,
      kind: row.kind,
      name: row.name,
      rev: 1,
      contentHash: '',
      updatedAt: now,
    }
    if (row.docKind !== undefined) record.docKind = row.docKind
    if (row.mime !== undefined) record.mime = row.mime
    if (row.fileKind !== undefined) record.fileKind = row.fileKind
    if (row.kind === 'document') {
      if (content?.text === undefined) throw new Error(`Document entry ${id} has no text`)
      record.text = content.text
    } else {
      if (content?.bytes === undefined) throw new Error(`File entry ${id} has no bytes`)
      record.bytes = new Uint8Array(content.bytes)
    }
    record.contentHash = hashRecord(record)
    records.push(record)
  }
  return records
}

// The clone boundary's drawing check: the payload must still be a drawing.
function drawingCloneProblem(name: string, text: string): string | null {
  let parsed: unknown
  try {
    parsed = parseYaml(text)
  } catch {
    return `Drawing "${name}" cannot be read`
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return `Drawing "${name}" is not a YAML object`
  }
  return (parsed as DocumentSpec).kind === 'drawing'
    ? null
    : `Drawing "${name}" does not carry kind: drawing`
}

// A dev/test consistency check: every live document's stored manifest edges
// equal the references its own text names. File ids that name no workspace entry
// are not edges (adoptFiles only adopts files it can resolve), while dangling
// document ids are recorded because a document reference is an edge even before
// its target lands.
export async function edgesMatchText(
  workspace: string,
  store: WorkspaceStore = getWorkspaceStore(),
): Promise<boolean> {
  const tree = (await store.open(workspace)).tree
  const trashed = new Set(tree.manifest.trash)
  const fileIds = new Set(Object.entries(tree.manifest.entries)
    .filter(([, row]) => row.kind === 'file')
    .map(([id]) => id))
  for (const [id, row] of Object.entries(tree.manifest.entries)) {
    if (row.kind !== 'document' || trashed.has(id)) continue
    const text = tree.contents.get(id)?.text ?? ''
    const spec = parseDocumentSpec(text)
    const refs = spec ? refsInSpec(spec) : { documents: [], files: [] }
    const expected = [...new Set([
      ...refs.documents,
      ...refs.files.filter(ref => fileIds.has(ref)),
    ])].sort()
    const stored = tree.manifest.references[id] ?? []
    if (stored.length !== expected.length || stored.some((ref, index) => ref !== expected[index])) {
      return false
    }
  }
  return true
}

// Fill in the file payloads an open tree left unloaded, so serializeTree can
// assert the tree shape and emit real bytes (A5's deferred half). The reader is
// passed in because export must reach trashed file payloads too.
async function materializeFiles(read: (id: string) => Promise<WorkspaceEntry>, tree: WorkspaceTree): Promise<void> {
  for (const [id, row] of Object.entries(tree.manifest.entries)) {
    if (row.kind !== 'file' || tree.contents.has(id)) continue
    const entry = await read(id)
    const bytes = entry.bytes ?? new Uint8Array(0)
    // A bytes-less file entry would violate assertTree; materializing the
    // missing payload as empty keeps the export shape honest.
    tree.contents.set(id, { bytes: new Uint8Array(bytes) })
  }
}

let instance: WorkspaceStore | null = null

// The lazy singleton, following getFileRegistry, so importing the type from
// this barrel never opens a database connection.
export function getWorkspaceStore(): WorkspaceStore {
  if (!instance) instance = new IdbWorkspaceStore()
  return instance
}
