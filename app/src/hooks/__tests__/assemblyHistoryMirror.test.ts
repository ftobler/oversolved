// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from '@testing-library/react'
import { renderHookStrict } from '@/testing/renderHookStrict'
import { useAssemblyUndoRedo } from '@/hooks/useAssemblyUndoRedo'
import { assemblyHistory } from '@/stores/assemblyHistory'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA, setAssemblyCallbacks } from '@/stores/assemblyStore'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import type { AssemblyMutationWire } from '@/utils/assemblyMutationWire'
import type { AssemblyDoc } from '@/types/cad'

// assemblyStore.undoStack/redoStack are the session's read mirror, not a second
// engine: the session's onChange republishes them after every entry point.
// These rows prove the mirror the toolbar reads equals the engine it writes, so
// the two cannot drift while a drag or a coalescing session is in flight.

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
  return {
    type: 'add_part',
    docId: `d-${handle}`,
    docRev: 1,
    handle,
    featureId: handle,
  }
}

function setPosition(handle: string, tx: number): AssemblyMutationWire {
  return { type: 'set_part_position', handle, pos: { tx, ty: 0, tz: 0 } }
}

function openAt(doc: AssemblyDoc): void {
  const opened = assemblyHistory.open(doc, { cap: 50 })
  if (!opened.ok) throw new Error(opened.message)
}

function expectMirrorMatchesHistory() {
  const { undoStack, redoStack } = useAssemblyStore.getState()
  expect(undoStack).toEqual([...assemblyHistory.undoEntries()])
  expect(redoStack).toEqual([...assemblyHistory.redoEntries()])
}

describe('assembly history mirror', () => {
  beforeEach(resetStore)

  it('mirrors a one-shot push, undo and redo in step with the engine', () => {
    openAt(docWith(['a']))
    const docRef = { current: assemblyHistory.doc() }
    const setDoc = vi.fn((d: React.SetStateAction<AssemblyDoc | null>) => { docRef.current = d as AssemblyDoc })
    const { result } = renderHookStrict(() => useAssemblyUndoRedo(
      docRef as React.MutableRefObject<AssemblyDoc | null>, setDoc, vi.fn(),
    ))

    act(() => { assemblyHistory.oneShot(addPart('b')) })
    expect(result.current.undoStack).toHaveLength(1)
    expectMirrorMatchesHistory()

    act(() => { result.current.handleUndo() })
    expect(result.current.undoStack).toHaveLength(0)
    expect(result.current.redoStack).toHaveLength(1)
    expectMirrorMatchesHistory()

    act(() => { result.current.handleRedo() })
    expect(result.current.redoStack).toHaveLength(0)
    expectMirrorMatchesHistory()
  })

  it('keeps the mirror on the pre-session entry across a cancel', () => {
    openAt(docWith(['a']))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const docRef = { current: assemblyHistory.doc() }
    const setDoc = vi.fn((d: React.SetStateAction<AssemblyDoc | null>) => { docRef.current = d as AssemblyDoc })
    const { result } = renderHookStrict(() => useAssemblyUndoRedo(
      docRef as React.MutableRefObject<AssemblyDoc | null>, setDoc, vi.fn(),
    ))

    act(() => { useAssemblyStore.getState().openInstanceEditor('b') })
    act(() => { result.current.mutate('Set position', setPosition('b', 5)) })
    act(() => { result.current.cancelSession() })

    expect(docRef.current).toEqual(docWith(['a', 'b']))
    expect(result.current.undoStack.map(e => e.label)).toEqual(['Add part'])
    expect(result.current.redoStack).toHaveLength(0)
    expectMirrorMatchesHistory()
  })

  it('mirrors the coalesced session entry on commit', () => {
    openAt(docWith(['a']))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const docRef = { current: assemblyHistory.doc() }
    const setDoc = vi.fn((d: React.SetStateAction<AssemblyDoc | null>) => { docRef.current = d as AssemblyDoc })
    const { result } = renderHookStrict(() => useAssemblyUndoRedo(
      docRef as React.MutableRefObject<AssemblyDoc | null>, setDoc, vi.fn(),
    ))

    act(() => { useAssemblyStore.getState().openInstanceEditor('b') })
    act(() => { result.current.mutate('Set position', setPosition('b', 3)) })
    act(() => { result.current.mutate('Set position', setPosition('b', 7)) })
    act(() => { result.current.commitSession() })

    expect(result.current.undoStack.map(e => e.label)).toEqual(['Add part', 'Set position'])
    expectMirrorMatchesHistory()
  })

  it('drops the preview entries when a compound step is abandoned', () => {
    openAt(docWith(['a']))
    expect(assemblyHistory.beginPreview()).toBe(true)
    expect(assemblyHistory.previewApply(addPart('b'))).toBe(true)
    expect(assemblyHistory.previewApply(addPart('c'))).toBe(true)
    expect(assemblyHistory.cancelPreview()).toBe(true)

    expect(assemblyHistory.undoEntries()).toHaveLength(0)
    expectMirrorMatchesHistory()
  })

  // The module lifetime is the whole point of the singleton: a drag's pointer-up
  // commit can outlive the page's mount, so the stacks must survive a remount
  // and the new engine must be able to pop an entry the old one pushed.
  it('keeps the pushed entry across a remount, so the new engine still undoes it', () => {
    openAt(docWith(['a']))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const docB = assemblyHistory.doc()!
    const firstRef = { current: docB }
    const first = renderHookStrict(() => useAssemblyUndoRedo(
      firstRef as React.MutableRefObject<AssemblyDoc | null>,
      vi.fn((d: React.SetStateAction<AssemblyDoc | null>) => { firstRef.current = d as AssemblyDoc }),
      vi.fn(),
    ))
    expect(first.result.current.undoStack).toHaveLength(1)
    first.unmount()

    const secondRef = { current: docB }
    const second = renderHookStrict(() => useAssemblyUndoRedo(
      secondRef as React.MutableRefObject<AssemblyDoc | null>,
      vi.fn((d: React.SetStateAction<AssemblyDoc | null>) => { secondRef.current = d as AssemblyDoc }),
      vi.fn(),
    ))
    act(() => { second.result.current.handleUndo() })

    expect(secondRef.current).toEqual(docWith(['a']))
    expect(second.result.current.undoStack).toHaveLength(0)
    expect(second.result.current.redoStack).toHaveLength(1)
    expectMirrorMatchesHistory()
  })

  // A remount loses the hook's dirty pin but not the engine's open edit. Undo
  // must resolve that edit before it reads availability, or an edit on an
  // otherwise empty stack is dropped as "nothing to undo".
  it('a remounted engine still undoes an edit whose pin was lost', () => {
    openAt(docWith(['a']))
    const docA = assemblyHistory.doc()!
    const docRef = { current: docA }
    const first = renderHookStrict(() => useAssemblyUndoRedo(
      docRef as React.MutableRefObject<AssemblyDoc | null>,
      vi.fn((d: React.SetStateAction<AssemblyDoc | null>) => { docRef.current = d as AssemblyDoc }),
      vi.fn(),
    ))
    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })
    act(() => { first.result.current.mutate('Set position', setPosition('a', 5)) })
    expect(assemblyHistory.undoLength()).toBe(0)
    first.unmount()

    const secondSet = vi.fn((d: React.SetStateAction<AssemblyDoc | null>) => { docRef.current = d as AssemblyDoc })
    const second = renderHookStrict(() => useAssemblyUndoRedo(
      docRef as React.MutableRefObject<AssemblyDoc | null>, secondSet, vi.fn(),
    ))
    act(() => { second.result.current.handleUndo() })

    expect(assemblyHistory.doc()).toEqual(docA)
    expect(second.result.current.redoStack.map(e => e.label)).toEqual(['Set position'])
  })

  // The dirty pin is hook state, so a remounted engine has nothing to rewind.
  // Its cancel must leave the engine's transaction and the stacks alone.
  it('a cancel on a remounted engine with no pin leaves the stacks alone', () => {
    openAt(docWith(['a']))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const docRef = { current: assemblyHistory.doc() }
    const firstSet = vi.fn((d: React.SetStateAction<AssemblyDoc | null>) => { docRef.current = d as AssemblyDoc })
    const first = renderHookStrict(() => useAssemblyUndoRedo(
      docRef as React.MutableRefObject<AssemblyDoc | null>, firstSet, vi.fn(),
    ))
    act(() => { useAssemblyStore.getState().openInstanceEditor('b') })
    act(() => { first.result.current.mutate('Set position', setPosition('b', 5)) })
    first.unmount()

    const secondSet = vi.fn()
    const second = renderHookStrict(() => useAssemblyUndoRedo(
      docRef as React.MutableRefObject<AssemblyDoc | null>, secondSet, vi.fn(),
    ))
    act(() => { second.result.current.cancelSession() })

    expect(secondSet).not.toHaveBeenCalled()
    expect(second.result.current.undoStack.map(e => e.label)).toEqual(['Add part'])
    expect(second.result.current.redoStack).toHaveLength(0)
    expectMirrorMatchesHistory()
  })
})
