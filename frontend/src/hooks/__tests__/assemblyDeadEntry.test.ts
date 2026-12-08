// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from '@testing-library/react'
import { renderHookStrict } from '@/testing/renderHookStrict'
import { useAssemblyUndoRedo } from '@/hooks/useAssemblyUndoRedo'
import { assemblyHistory } from '@/stores/assemblyHistory'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA, setAssemblyCallbacks } from '@/stores/assemblyStore'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { assemblyDocEquals, setInstanceVisible } from '@/utils/assemblyMutations'
import { MAX_UNDO_DEPTH } from '@/config/undoConfig'
import type { AssemblyMutationWire } from '@/utils/assemblyMutationWire'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import type { AssemblyUndoLabel } from '@/utils/core/assemblyUndoLabels'
import type { AssemblyDoc } from '@/types/cad'

// The conservation invariant is observable only when the cap is small; at 50 a
// `<= MAX_UNDO_DEPTH` assertion is vacuous.
vi.mock('@/config/undoConfig', () => ({ MAX_UNDO_DEPTH: 3 }))

function resetStore() {
  assemblyHistory.close()
  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  useAssemblyStore.getState().clearAssemblyHistory()
  useAssemblyStore.setState({
    subject: null, activeMateField: null, mateFieldDirty: false,
    pickCandidates: [], pickIndex: -1,
    editingSubject: { kind: 'none' },
  })
  useUnsavedChangesStore.getState().setDirty(false)
  setAssemblyCallbacks(null)
}

function docWith(featureIds: string[]): AssemblyDoc {
  return {
    kind: 'assembly',
    features: featureIds.map(id => ({ id, kind: 'part_instance', instance: {
      handle: id, doc_id: `d-${id}`, doc_rev: 1, transform: { ...IDENTITY_TRANSFORM }, visible: true,
    } })),
  }
}

function addPart(handle: string): AssemblyMutationWire {
  return { type: 'add_part', docId: `d-${handle}`, docRev: 1, handle, featureId: handle }
}

function setPosition(handle: string, tx: number): AssemblyMutationWire {
  return { type: 'set_part_position', handle, pos: { tx, ty: 0, tz: 0 } }
}

function openAt(doc: AssemblyDoc, cap = 50): void {
  const opened = assemblyHistory.open(doc, { cap })
  if (!opened.ok) throw new Error(opened.message)
}

function hookFor(docRef: { current: AssemblyDoc | null }, requestSolve = vi.fn()) {
  const setDoc = vi.fn((d: React.SetStateAction<AssemblyDoc | null>) => { docRef.current = d as AssemblyDoc })
  const view = renderHookStrict(() => useAssemblyUndoRedo(
    docRef as React.MutableRefObject<AssemblyDoc | null>, setDoc, requestSolve,
  ))
  return { view, setDoc, requestSolve }
}

describe('assembly dead undo entries', () => {
  beforeEach(resetStore)

  // The structural compare stays the preflight's no-op guard: every
  // assemblyMutations function mints a fresh doc even for a value no-op.
  it('assemblyDocEquals sees a same-value mutation as equal', () => {
    const doc = docWith(['a'])
    const same = setInstanceVisible(doc, 'a', true)
    expect(same).not.toBe(doc)  // the mutation mints a fresh doc...
    expect(assemblyDocEquals(doc, same)).toBe(true)  // ...that is structurally a no-op
    expect(assemblyDocEquals(doc, setInstanceVisible(doc, 'a', false))).toBe(false)
  })

  // A same-value toggle reaches the session only if the preflight missed it;
  // the session's own no-op guard must still record nothing, keep the redo
  // branch and leave the document clean.
  it('a same-value visibility toggle through the session pushes nothing, stays clean and keeps redo', () => {
    useUnsavedChangesStore.getState().setDirty(false)
    openAt(docWith(['a']))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const docRef = { current: assemblyHistory.doc() }
    const { view } = hookFor(docRef)
    act(() => { view.result.current.handleUndo() })
    expect(view.result.current.redoStack).toHaveLength(1)
    useUnsavedChangesStore.getState().setDirty(false)

    act(() => {
      view.result.current.mutateOneShot('Toggle visibility', { type: 'set_part_visible', handle: 'a', visible: true })
    })

    expect(view.result.current.undoStack).toHaveLength(0)
    expect(view.result.current.redoStack).toHaveLength(1)
    expect(useUnsavedChangesStore.getState().dirty).toBe(false)

    // A real flip still records its step and clears the redo branch.
    act(() => {
      view.result.current.mutateOneShot('Toggle visibility', { type: 'set_part_visible', handle: 'a', visible: false })
    })
    expect(view.result.current.undoStack).toHaveLength(1)
    expect(view.result.current.redoStack).toHaveLength(0)
    expect(useUnsavedChangesStore.getState().dirty).toBe(true)
  })

  it('a session typed back to its start commits no entry', () => {
    openAt(docWith(['a']))
    const docRef = { current: assemblyHistory.doc() }
    const { view } = hookFor(docRef)

    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 5)) })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 0)) })
    act(() => { view.result.current.commitSession() })

    expect(view.result.current.undoStack).toHaveLength(0)
    expect(view.result.current.redoStack).toHaveLength(0)
    expect(useUnsavedChangesStore.getState().dirty).toBe(false)

    // The drop must not poison the next, real session.
    act(() => { view.result.current.mutate('Set position', setPosition('a', 7)) })
    act(() => { view.result.current.commitSession() })
    expect(view.result.current.undoStack).toHaveLength(1)
  })

  it('undo with a null docRef is a no-op that keeps the stacks paired', () => {
    openAt(docWith(['a']))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const docRef = { current: null as AssemblyDoc | null }
    const { view, setDoc, requestSolve } = hookFor(docRef)

    act(() => { view.result.current.handleUndo() })

    expect(setDoc).not.toHaveBeenCalled()
    expect(requestSolve).not.toHaveBeenCalled()
    expect(view.result.current.undoStack).toHaveLength(1)
    expect(view.result.current.redoStack).toHaveLength(0)
  })

  it('redo restores the exact departing doc and never shares the stack entry', () => {
    openAt(docWith(['a']))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const docB = assemblyHistory.doc()!
    const docRef = { current: docB }
    const { view } = hookFor(docRef)

    act(() => { view.result.current.handleUndo() })
    expect(view.result.current.redoStack[0].doc).toEqual(docWith(['a', 'b']))
    expect(view.result.current.redoStack[0].doc).not.toBe(docB)

    // The parked snapshot is in Rust; mutating the object this test still holds
    // cannot rewrite what redo restores.
    docB.features!.push({ id: 'x', kind: 'part_instance', instance: {
      handle: 'x', doc_id: 'd-x', doc_rev: 1, transform: { ...IDENTITY_TRANSFORM }, visible: true,
    } })
    act(() => { view.result.current.handleRedo() })
    expect(docRef.current).toEqual(docWith(['a', 'b']))
    expect(view.result.current.undoStack[0].doc).toEqual(docWith(['a']))
  })

  it('round-trips repeatedly without either stack exceeding the depth', () => {
    openAt(docWith(['f0']), MAX_UNDO_DEPTH)
    const docRef = { current: assemblyHistory.doc() }
    const { view } = hookFor(docRef)

    for (let i = 0; i < 8; i++) {
      act(() => { view.result.current.mutateOneShot(`op ${i}` as AssemblyUndoLabel, addPart(`f${i + 1}`)) })
    }
    expect(view.result.current.undoStack).toHaveLength(3)

    for (let i = 0; i < 8; i++) act(() => { view.result.current.handleUndo() })
    expect(view.result.current.undoStack).toHaveLength(0)
    expect(view.result.current.redoStack).toHaveLength(3)

    for (let i = 0; i < 8; i++) act(() => { view.result.current.handleRedo() })
    expect(view.result.current.redoStack).toHaveLength(0)
    expect(view.result.current.undoStack).toHaveLength(3)

    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 3; j++) act(() => { view.result.current.handleUndo() })
      for (let j = 0; j < 3; j++) act(() => { view.result.current.handleRedo() })
      expect(view.result.current.undoStack.length + view.result.current.redoStack.length)
        .toBeLessThanOrEqual(MAX_UNDO_DEPTH)
    }
  })

  // The cleared-label no-op: setting a label then clearing it re-mints the same
  // default, so the session must see an unchanged document and charge nothing.
  it('a mate label set and cleared back through the session charges no dead entry', () => {
    openAt(mateDoc())
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const docRef = { current: assemblyHistory.doc() }
    const { view } = hookFor(docRef)
    act(() => { view.result.current.handleUndo() })
    expect(view.result.current.redoStack).toHaveLength(1)
    useUnsavedChangesStore.getState().setDirty(false)

    let applied = true
    act(() => { applied = assemblyHistory.oneShot({ type: 'rename_mate', id: 'm1', label: 'Fixed 1' }) })
    expect(applied).toBe(false)

    expect(view.result.current.undoStack).toHaveLength(0)
    expect(view.result.current.redoStack).toHaveLength(1)
    expect(useUnsavedChangesStore.getState().dirty).toBe(false)
    expect(assemblyHistory.doc()).toEqual(mateDoc())
  })

  // The pure helper still has the cleared-label case; the session's copy is the
  // same document compare.
  it('assemblyDocEquals ignores object key order but catches a real change', () => {
    const a = mateDoc()
    const reordered: AssemblyDoc = {
      features: a.features!.map(f => ({ mate: f.mate, id: f.id, kind: f.kind })),
      kind: 'assembly',
    }
    expect(assemblyDocEquals(a, reordered)).toBe(true)
    expect(assemblyDocEquals(a, {
      ...reordered,
      features: [{ ...reordered.features![0], id: 'm2' }],
    })).toBe(false)
  })

})

function mateDoc(): AssemblyDoc {
  return {
    kind: 'assembly',
    features: [{
      id: 'm1',
      kind: 'mate',
      mate: {
        kind: 'fixed',
        label: 'Fixed 1',
        ref_a: { part: 'p1', anchor: 'a1' },
        ref_b: { part: 'p2', anchor: 'b1' },
      },
    }],
  }
}
