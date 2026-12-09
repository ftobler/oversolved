// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { createDocSession } from '@/session/DocSession'
import { cloneDocForUndo } from '@/utils/yamlMutations/undoSnapshot'
import { createFakeSolveScheduler } from '@/session/__tests__/fakeSolveScheduler'
import { assemblyHistory } from '@/stores/assemblyHistory'
import { usePartEditorStore, DEFAULT_PART_EDITOR_DATA } from '@/stores/partEditorStore'
import { MAX_UNDO_DEPTH } from '@/config/undoConfig'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import type { AssemblyDoc, Mutation, PartDoc, SketchData } from '@/types/cad'
import { editorState } from '@/stores/editorState'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'

// The part engine (the DocSession history) and the assembly engine
// (useAssemblyUndoRedo) expose different APIs over different document types,
// but they promise the same undo semantics. This file asserts that shared
// contract through a thin per-engine adapter, so a future change to one engine
// that breaks parity with the other fails here rather than shipping silently.
type AnyDoc = PartDoc | AssemblyDoc

interface UndoContractHarness {
  setLive: (doc: AnyDoc | null) => void
  // Records one step whose restored doc is `doc`; the live doc is untouched.
  push: (doc: AnyDoc) => void
  undo: () => void
  redo: () => void
  // The tracked feature id of each entry, oldest first, so retention and
  // identity are observable through both engines' differently shaped entries.
  undoIds: () => string[]
  redoIds: () => string[]
  live: () => AnyDoc | null
  // Rewrites the tracked feature id in place, standing in for any path that
  // mutates the live doc without going through a push.
  corruptFeatureId: (doc: AnyDoc) => void
}

const makePartDoc = (id: string): PartDoc =>
  ({ version: 1, kind: 'part', features: [{ id, kind: 'sketch' }] }) as PartDoc

const makeAssemblyDoc = (id: string): AssemblyDoc => ({
  kind: 'assembly',
  features: [{
    id,
    kind: 'part_instance',
    instance: {
      handle: id, doc_id: `d-${id}`, doc_rev: 1,
      transform: { ...IDENTITY_TRANSFORM }, visible: true,
    },
  }],
})

function partEntryId(doc: PartDoc): string {
  return doc.features?.[0]?.id ?? ''
}

function createPartHarness(): UndoContractHarness {
  usePartEditorStore.setState(DEFAULT_PART_EDITOR_DATA)
  editorState.getState().resetEditorState()
  useUnsavedChangesStore.getState().setDirty(false)

  const cell: { current: PartDoc | null } = { current: null }
  const solve = createFakeSolveScheduler<PartDoc>()
  const facts = { editingFeatureId: null as string | null, rollbackPosition: null as number | null }
  const dirty = { dirty: false, saves: 0, savedHash: null as number | null }
  const solveResults: { current: Record<string, SketchData> } = { current: {} }
  const session = createDocSession({
    cloneDoc: cloneDocForUndo,
    doc: { get: () => cell.current, set: next => { cell.current = next } },
    solve,
    solveResults: { get: () => solveResults.current, set: next => { solveResults.current = next } },
    editorFacts: () => facts,
    dirtyFacts: () => dirty,
  })

  return {
    setLive: (doc) => { cell.current = doc as PartDoc | null },
    push: (doc) => { session.pushUndo('push', doc as PartDoc, { type: 'add_sketch' } as Mutation) },
    undo: () => { session.undo() },
    redo: () => { session.redo() },
    undoIds: () => session.historyEntries().undo.map(e => partEntryId(e.doc)),
    redoIds: () => session.historyEntries().redo.map(e => partEntryId(e.doc)),
    live: () => cell.current,
    corruptFeatureId: (doc) => {
      const feature = (doc as PartDoc).features?.[0]
      if (feature) feature.id = 'corrupted'
    },
  }
}

const engines = [
  { name: 'DocSession history (part)', makeDoc: makePartDoc, createHarness: createPartHarness },
]

describe.each(engines)('undo engine contract: $name', ({ makeDoc, createHarness }) => {
  it('a fresh push clears the redo branch', () => {
    const h = createHarness()
    h.setLive(makeDoc('a'))
    h.push(makeDoc('a'))
    h.undo()
    expect(h.redoIds()).toHaveLength(1)

    h.push(makeDoc('b'))

    expect(h.redoIds()).toHaveLength(0)
    expect(h.undoIds()).toHaveLength(1)
  })

  it('undo then redo round-trips the document value back to the post-edit state', () => {
    const h = createHarness()
    const pre = makeDoc('pre')
    const post = makeDoc('post')
    h.setLive(post)
    h.push(pre)

    h.undo()
    expect(h.live()).toEqual(pre)

    h.redo()
    expect(h.live()).toEqual(post)
  })

  it('entries hold snapshots, not references, so mutating the source cannot rewrite history', () => {
    const h = createHarness()
    h.setLive(makeDoc('live'))
    const source = makeDoc('source')
    h.push(source)

    h.corruptFeatureId(source)

    expect(h.undoIds()).toEqual(['source'])
  })

  it('the cap drops the oldest entries and keeps the newest', () => {
    const h = createHarness()
    const pushes = MAX_UNDO_DEPTH + 3
    for (let i = 0; i < pushes; i++) h.push(makeDoc(`f${i}`))

    const ids = h.undoIds()

    expect(ids).toHaveLength(MAX_UNDO_DEPTH)
    expect(ids[0]).toBe(`f${pushes - MAX_UNDO_DEPTH}`)
    expect(ids[ids.length - 1]).toBe(`f${pushes - 1}`)
  })

  it('a move shifts exactly one entry, so undo plus redo stays constant', () => {
    const h = createHarness()
    h.setLive(makeDoc('live'))
    for (let i = 0; i < 5; i++) h.push(makeDoc(`f${i}`))

    const total = h.undoIds().length + h.redoIds().length
    expect(total).toBe(5)

    for (let i = 0; i < 3; i++) {
      h.undo()
      h.redo()
      expect(h.undoIds().length + h.redoIds().length).toBe(total)
    }
  })

  it('with no live document, undo and redo are no-ops that leave the stacks paired', () => {
    const h = createHarness()
    h.setLive(makeDoc('live'))
    h.push(makeDoc('a'))

    h.setLive(null)
    h.undo()
    expect(h.undoIds()).toEqual(['a'])
    expect(h.redoIds()).toEqual([])

    h.setLive(makeDoc('post'))
    h.undo()
    expect(h.redoIds()).toHaveLength(1)

    h.setLive(null)
    h.redo()
    expect(h.undoIds()).toHaveLength(0)
    expect(h.redoIds()).toHaveLength(1)
  })
})

describe('assembly session undo contract', () => {
  function openAt(doc: AssemblyDoc): void {
    const opened = assemblyHistory.open(doc, { cap: MAX_UNDO_DEPTH })
    expect(opened.ok).toBe(true)
  }

  const addPart = (handle: string) => ({
    type: 'add_part' as const, docId: `d-${handle}`, docRev: 1, handle, featureId: handle,
  })

  it('a fresh one-shot clears the redo branch', () => {
    openAt(makeAssemblyDoc('a'))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    expect(assemblyHistory.undo()).toBe(true)
    expect(assemblyHistory.redoLength()).toBe(1)

    expect(assemblyHistory.oneShot(addPart('c'))).toBe(true)
    expect(assemblyHistory.redoLength()).toBe(0)
    expect(assemblyHistory.undoLength()).toBe(1)
  })

  it('undo then redo round-trips the document value', () => {
    openAt(makeAssemblyDoc('a'))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const post = assemblyHistory.doc()

    expect(assemblyHistory.undo()).toBe(true)
    expect(assemblyHistory.doc()).toEqual(makeAssemblyDoc('a'))

    expect(assemblyHistory.redo()).toBe(true)
    expect(assemblyHistory.doc()).toEqual(post)
  })

  it('entries hold snapshots, not references, so mutating the source cannot rewrite history', () => {
    openAt(makeAssemblyDoc('a'))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const live = assemblyHistory.doc()!
    const post = JSON.parse(JSON.stringify(live)) as AssemblyDoc
    expect(assemblyHistory.undo()).toBe(true)

    // The object this test still holds is only a parsed snapshot. Mutating it
    // cannot reach the Rust entry redo will restore.
    live.features![0].instance!.handle = 'corrupted'

    expect(assemblyHistory.redo()).toBe(true)
    expect(assemblyHistory.doc()).toEqual(post)
  })

  it('the cap drops the oldest entries and keeps the newest', () => {
    openAt(makeAssemblyDoc('f0'))
    const pushes = MAX_UNDO_DEPTH + 3
    for (let i = 0; i < pushes; i++) {
      expect(assemblyHistory.oneShot(addPart(`f${i + 1}`))).toBe(true)
    }
    // Each entry is the pre-add document, so the oldest survivor is the doc
    // with (pushes - depth) parts and the newest is the one before the last add.
    const counts = assemblyHistory.undoEntries().map(entry => entry.doc.features?.length ?? 0)
    expect(counts).toHaveLength(MAX_UNDO_DEPTH)
    expect(counts[0]).toBe(pushes - MAX_UNDO_DEPTH + 1)
    expect(counts[counts.length - 1]).toBe(pushes)
  })

  it('a move shifts exactly one entry, so undo plus redo stays constant', () => {
    openAt(makeAssemblyDoc('f0'))
    for (let i = 0; i < 5; i++) expect(assemblyHistory.oneShot(addPart(`f${i + 1}`))).toBe(true)

    const total = assemblyHistory.undoLength() + assemblyHistory.redoLength()
    expect(total).toBe(5)
    for (let i = 0; i < 3; i++) {
      assemblyHistory.undo()
      assemblyHistory.redo()
      expect(assemblyHistory.undoLength() + assemblyHistory.redoLength()).toBe(total)
    }
  })

  it('with no session open, undo and redo are no-ops that leave empty stacks', () => {
    assemblyHistory.close()
    expect(assemblyHistory.undo()).toBe(false)
    expect(assemblyHistory.redo()).toBe(false)
    expect(assemblyHistory.undoLength()).toBe(0)
    expect(assemblyHistory.redoLength()).toBe(0)
  })
})
