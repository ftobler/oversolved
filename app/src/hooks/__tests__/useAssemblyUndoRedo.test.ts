// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from '@testing-library/react'
import { stringify as stringifyYaml } from 'yaml'
import { renderHookStrict } from '@/testing/renderHookStrict'
import { useAssemblyUndoRedo } from '@/hooks/useAssemblyUndoRedo'
import { assemblyHistory } from '@/stores/assemblyHistory'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA, setAssemblyCallbacks } from '@/stores/assemblyStore'
import { useUnsavedChangesStore, hashSavedText } from '@/stores/unsavedChangesStore'
import { assemblyEntityKey } from '@/utils/anchorCandidates'
import { findInstance, findMate } from '@/utils/assemblyMutations'
import type { AssemblyMutationWire } from '@/utils/assemblyMutationWire'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import type { AssemblyDoc } from '@/types/cad'

// The module-level session holds the document and the stacks, so every test
// starts from a closed session and the empty mirror.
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

function openAt(doc: AssemblyDoc): void {
  const opened = assemblyHistory.open(doc, { cap: 50 })
  if (!opened.ok) throw new Error(opened.message)
}

function mount(requestSolve = vi.fn()) {
  const docRef: { current: AssemblyDoc | null } = { current: assemblyHistory.doc() }
  const setDoc = vi.fn((d: React.SetStateAction<AssemblyDoc | null>) => { docRef.current = d as AssemblyDoc })
  const view = renderHookStrict(() => useAssemblyUndoRedo(
    docRef as React.MutableRefObject<AssemblyDoc | null>, setDoc, requestSolve,
  ))
  return { docRef, setDoc, requestSolve, view }
}

describe('useAssemblyUndoRedo', () => {
  beforeEach(resetStore)

  it('a one-shot adds to undoStack and clears redoStack', () => {
    openAt(docWith(['a']))
    const { view } = mount()

    act(() => { view.result.current.mutateOneShot('Add part', addPart('b')) })
    expect(view.result.current.undoStack).toHaveLength(1)
    expect(view.result.current.undoStack[0].label).toBe('Add part')

    act(() => { view.result.current.handleUndo() })
    expect(view.result.current.redoStack).toHaveLength(1)

    act(() => { view.result.current.mutateOneShot('Add part', addPart('c')) })
    expect(view.result.current.undoStack).toHaveLength(1)
    expect(view.result.current.redoStack).toHaveLength(0)
  })

  it('a visibility group is one entry and one undo reverts every instance', () => {
    openAt(docWith(['a', 'b', 'c']))
    const { view } = mount()

    act(() => {
      view.result.current.mutateOneShotGroup([
        { type: 'set_part_visible', handle: 'a', visible: false },
        { type: 'set_part_visible', handle: 'b', visible: false },
      ])
    })
    expect(view.result.current.undoStack).toHaveLength(1)
    expect(view.result.current.undoStack[0].label).toBe('Toggle visibility')
    const hidden = (handle: string) =>
      findInstance(assemblyHistory.doc()!, handle)?.visible === false
    expect(hidden('a')).toBe(true)
    expect(hidden('b')).toBe(true)
    expect(hidden('c')).toBe(false)

    act(() => { view.result.current.handleUndo() })
    expect(hidden('a')).toBe(false)
    expect(hidden('b')).toBe(false)
    expect(view.result.current.undoStack).toHaveLength(0)
    expect(view.result.current.redoStack).toHaveLength(1)

    // An empty or all-no-op group earns nothing and marks nothing dirty.
    useUnsavedChangesStore.getState().setDirty(false)
    act(() => { view.result.current.mutateOneShotGroup([]) })
    act(() => { view.result.current.mutateOneShotGroup([
      { type: 'set_part_visible', handle: 'a', visible: true },
    ]) })
    expect(view.result.current.undoStack).toHaveLength(0)
    expect(useUnsavedChangesStore.getState().dirty).toBe(false)
  })

  it('handleUndo restores the previous doc, mirrors the counterpart and re-solves', () => {
    openAt(docWith(['a']))
    const docA = assemblyHistory.doc()!
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const docB = assemblyHistory.doc()!
    const { docRef, setDoc, requestSolve, view } = mount()
    docRef.current = docB

    act(() => { view.result.current.handleUndo() })

    expect(setDoc).toHaveBeenCalledWith(docA)
    expect(docRef.current).toEqual(docA)
    expect(docRef.current).not.toBe(docA)
    expect(requestSolve).toHaveBeenCalledTimes(1)
    expect(view.result.current.undoStack).toHaveLength(0)
    expect(view.result.current.redoStack).toHaveLength(1)
    expect(view.result.current.redoStack[0].doc).toEqual(docB)
    expect(view.result.current.redoStack[0].doc).not.toBe(docB)
  })

  it('handleRedo restores the next doc', () => {
    openAt(docWith(['a']))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const docB = assemblyHistory.doc()!
    const { docRef, setDoc, view } = mount()
    docRef.current = docB
    act(() => { view.result.current.handleUndo() })
    setDoc.mockClear()

    act(() => { view.result.current.handleRedo() })
    expect(setDoc).toHaveBeenCalledWith(docB)
    expect(view.result.current.redoStack).toHaveLength(0)
    expect(view.result.current.undoStack).toHaveLength(1)
  })

  it('handleUndo on an empty stack is a no-op', () => {
    openAt(docWith(['a']))
    const { setDoc, requestSolve, view } = mount()
    act(() => { view.result.current.handleUndo() })
    expect(setDoc).not.toHaveBeenCalled()
    expect(requestSolve).not.toHaveBeenCalled()
    expect(view.result.current.undoStack).toHaveLength(0)
    expect(view.result.current.redoStack).toHaveLength(0)
  })

  it('handleRedo on an empty stack is a no-op', () => {
    openAt(docWith(['a']))
    const { setDoc, requestSolve, view } = mount()
    act(() => { view.result.current.handleRedo() })
    expect(setDoc).not.toHaveBeenCalled()
    expect(requestSolve).not.toHaveBeenCalled()
  })

  it('restoring a snapshot sets the dirty flag', () => {
    openAt(docWith(['a']))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const { view } = mount()
    useUnsavedChangesStore.getState().setDirty(false)

    act(() => { view.result.current.handleUndo() })
    expect(useUnsavedChangesStore.getState().dirty).toBe(true)
  })

  it('redo also sets the dirty flag', () => {
    openAt(docWith(['a']))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const { view } = mount()
    act(() => { view.result.current.handleUndo() })
    useUnsavedChangesStore.getState().setDirty(false)

    act(() => { view.result.current.handleRedo() })
    expect(useUnsavedChangesStore.getState().dirty).toBe(true)
  })

  it('undo disarms the mate-authoring state so no pick aims into a vanished feature', () => {
    openAt(docWith(['a']))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const { view } = mount()
    act(() => {
      useAssemblyStore.setState({
        activeMateField: { featureId: 'ghost', field: 'ref_a' },
        mateFieldDirty: true,
        pickCandidates: [{ part: 'a', anchor: 'a_v' }],
        pickIndex: 0,
      })
    })

    act(() => { view.result.current.handleUndo() })

    expect(useAssemblyStore.getState().activeMateField).toBeNull()
    expect(useAssemblyStore.getState().mateFieldDirty).toBe(false)
    expect(useAssemblyStore.getState().pickCandidates).toEqual([])
    expect(useAssemblyStore.getState().pickIndex).toBe(-1)
    expect(useAssemblyStore.getState().subject).toBeNull()
  })

  it('undo resets a store-owned transient field along with the rest', () => {
    openAt(docWith(['a']))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const { view } = mount()
    act(() => { useAssemblyStore.setState({ hoverLatched: true }) })
    act(() => { view.result.current.handleUndo() })
    expect(useAssemblyStore.getState().hoverLatched).toBe(false)
  })

  it('undo of an insert clears the B-rep selection, hover and selected part handle', () => {
    openAt(docWith(['a']))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const { view } = mount()
    act(() => {
      useAssemblyStore.setState({
        entitySelection: new Set([assemblyEntityKey('b', 0, 'face', 0)]),
        hoveredEntity: assemblyEntityKey('b', 0, 'face', 0),
        subject: { kind: 'part', handle: 'b', from: 'tree' },
      })
    })

    act(() => { view.result.current.handleUndo() })

    const after = useAssemblyStore.getState()
    expect(after.entitySelection.size).toBe(0)
    expect(after.hoveredEntity).toBeNull()
    expect(after.subject).toBeNull()
  })

  it('undo of a delete clears the selection naming the vanished body', () => {
    const initial = docWith(['p1', 'p2'])
    openAt(initial)
    expect(assemblyHistory.oneShot({ type: 'delete_part', handle: 'p2' })).toBe(true)
    const { view } = mount()
    const bFace = assemblyEntityKey('p2', 0, 'face', 0)
    act(() => {
      useAssemblyStore.getState().selectPart('p2')
      useAssemblyStore.setState({
        entitySelection: new Set([bFace]),
        hoveredEntity: bFace,
      })
    })

    act(() => { view.result.current.handleUndo() })

    expect(findInstance(assemblyHistory.doc()!, 'p2')).toBeDefined()
    const after = useAssemblyStore.getState()
    expect(after.subject).toBeNull()
    expect(after.entitySelection.size).toBe(0)
    expect(after.hoveredEntity).toBeNull()
  })

  it('cancel survives an in-place mutation of the cached document snapshot', () => {
    openAt(docWith(['a']))
    const docA = assemblyHistory.doc()!
    const { docRef, view } = mount()
    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 3)) })
    // A stray in-place edit of the snapshot this test holds must not rewrite
    // the engine's baseline.
    const cached = assemblyHistory.doc()!
    cached.features![0].instance!.handle = 'corrupted'

    act(() => { view.result.current.cancelSession() })

    expect(docRef.current).toEqual(docA)
  })

  it('committing one editor then cancelling a later editor keeps both steps separate', () => {
    openAt(docWith(['a']))
    const { view } = mount()
    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 1)) })
    act(() => { view.result.current.commitSession() })
    expect(view.result.current.undoStack.map(e => e.label)).toEqual(['Set position'])

    act(() => { view.result.current.mutate('Set position', setPosition('a', 4)) })
    act(() => { view.result.current.cancelSession() })

    expect(view.result.current.undoStack.map(e => e.label)).toEqual(['Set position'])
    expect(view.result.current.redoStack).toHaveLength(0)
    expect(findInstance(assemblyHistory.doc()!, 'a')!.transform.tx).toBe(1)
  })

  it('two ref picks fold into one entry', () => {
    const initial: AssemblyDoc = {
      kind: 'assembly',
      features: [
        { id: 'fp1', kind: 'part_instance', instance: {
          handle: 'p1', doc_id: 'd1', doc_rev: 1, transform: { ...IDENTITY_TRANSFORM }, visible: true,
        } },
        { id: 'fp2', kind: 'part_instance', instance: {
          handle: 'p2', doc_id: 'd2', doc_rev: 1, transform: { ...IDENTITY_TRANSFORM }, visible: true,
        } },
        { id: 'm1', kind: 'mate', mate: {
          kind: 'fixed', label: 'Fixed 1',
          ref_a: { part: '', anchor: '' }, ref_b: { part: '', anchor: '' },
        } },
      ],
    }
    openAt(initial)
    const { view } = mount()
    act(() => { useAssemblyStore.getState().openMateEditor('m1') })
    act(() => { view.result.current.mutate('Pick mate reference', {
      type: 'set_mate_ref', id: 'm1', field: 'ref_a', ref: { part: 'p1', anchor: 'a1' },
    }) })
    act(() => { view.result.current.mutate('Pick mate reference', {
      type: 'set_mate_ref', id: 'm1', field: 'ref_b', ref: { part: 'p2', anchor: 'b1' },
    }) })
    act(() => { view.result.current.commitSession() })

    expect(view.result.current.undoStack.map(e => e.label)).toEqual(['Pick mate reference'])
    expect(findMate(assemblyHistory.doc()!, 'm1')!.ref_b).toEqual({ part: 'p2', anchor: 'b1' })
  })

  it('a fold records nothing until the close and commit lands one entry', () => {
    openAt(docWith(['a']))
    const { view } = mount()
    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })

    act(() => { view.result.current.mutate('Set position', setPosition('a', 3)) })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 7)) })
    expect(view.result.current.undoStack).toHaveLength(0)
    expect(findInstance(assemblyHistory.doc()!, 'a')!.transform.tx).toBe(7)

    act(() => { view.result.current.commitSession() })
    expect(view.result.current.undoStack.map(e => e.label)).toEqual(['Set position'])
    expect(view.result.current.undoStack[0].doc).toEqual(docWith(['a']))
  })

  it('cancel rewinds the whole doc to the session baseline and pushes nothing', () => {
    openAt(docWith(['a']))
    const docA = assemblyHistory.doc()!
    const { docRef, view } = mount()
    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 3)) })

    act(() => { view.result.current.cancelSession() })

    expect(docRef.current).toEqual(docA)
    expect(view.result.current.undoStack).toHaveLength(0)
    expect(view.result.current.redoStack).toHaveLength(0)
    act(() => { view.result.current.commitSession() })
    expect(view.result.current.undoStack).toHaveLength(0)
  })

  it('undo mid-session reverts only the session edits', () => {
    openAt(docWith(['a']))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const docB = assemblyHistory.doc()!
    const { view } = mount()
    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 5)) })
    expect(view.result.current.undoStack).toHaveLength(1)  // folded, not pushed

    act(() => { view.result.current.handleUndo() })

    expect(assemblyHistory.doc()).toEqual(docB)
    expect(view.result.current.undoStack.map(e => e.label)).toEqual(['Add part'])
    expect(view.result.current.redoStack.map(e => e.label)).toEqual(['Set position'])
    expect(useAssemblyStore.getState().editingSubject).toEqual({ kind: 'none' })
  })

  it('undo mid-session on an empty stack still reverts the session edits', () => {
    openAt(docWith(['a']))
    const docA = assemblyHistory.doc()!
    const { view } = mount()
    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 3)) })
    expect(view.result.current.undoStack).toHaveLength(0)

    act(() => { view.result.current.handleUndo() })
    expect(assemblyHistory.doc()).toEqual(docA)
    expect(view.result.current.undoStack).toHaveLength(0)
    expect(view.result.current.redoStack.map(e => e.label)).toEqual(['Set position'])

    act(() => { view.result.current.handleRedo() })
    expect(findInstance(assemblyHistory.doc()!, 'a')!.transform.tx).toBe(3)
  })

  it('redo mid-session commits the session and clears the redo branch', () => {
    openAt(docWith(['a']))
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const { view } = mount()
    act(() => { view.result.current.handleUndo() })
    expect(view.result.current.redoStack).toHaveLength(1)

    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 3)) })
    act(() => { view.result.current.handleRedo() })

    expect(findInstance(assemblyHistory.doc()!, 'a')!.transform.tx).toBe(3)
    expect(view.result.current.undoStack.map(e => e.label)).toEqual(['Set position'])
    expect(view.result.current.redoStack).toHaveLength(0)
  })

  it('undo mid-session with no net change undoes the previous step', () => {
    openAt(docWith(['a']))
    const docA = assemblyHistory.doc()!
    expect(assemblyHistory.oneShot(addPart('b'))).toBe(true)
    const docB = assemblyHistory.doc()!
    const { view } = mount()
    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 5)) })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 0)) })

    act(() => { view.result.current.handleUndo() })

    expect(assemblyHistory.doc()).toEqual(docA)
    expect(view.result.current.undoStack).toHaveLength(0)
    expect(view.result.current.redoStack.map(e => e.label)).toEqual(['Add part'])
    expect(docB).not.toEqual(docA)
  })

  it('undo and redo on an empty stack leave the open editor open', () => {
    openAt(docWith(['a']))
    const { view } = mount()
    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })
    act(() => { view.result.current.handleUndo() })
    expect(useAssemblyStore.getState().editingSubject).toEqual({ kind: 'instance', handle: 'a' })

    act(() => { useAssemblyStore.getState().openMateEditor('m1') })
    act(() => { view.result.current.handleRedo() })
    expect(useAssemblyStore.getState().editingSubject).toEqual({ kind: 'mate', id: 'm1' })
  })

  // The dirty flag is pinned at the first folded edit, not when the editor
  // opened: a one-shot landing in between is a real unsaved change and Cancel
  // has no business marking the document clean again.
  it('cancel restores the dirty flag as of the pin, not of the editor open', () => {
    openAt(docWith(['a']))
    const { docRef, view } = mount()
    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })

    act(() => { view.result.current.mutateOneShot('Toggle visibility', {
      type: 'set_part_visible', handle: 'a', visible: false,
    }) })
    expect(useUnsavedChangesStore.getState().dirty).toBe(true)
    const afterOneShot = assemblyHistory.doc()!

    act(() => { view.result.current.mutate('Set position', setPosition('a', 5)) })
    act(() => { view.result.current.cancelSession() })

    expect(docRef.current).toEqual(afterOneShot)
    expect(useUnsavedChangesStore.getState().dirty).toBe(true)
  })

  it('cancel after a save with no edit leaves the rewound doc clean', () => {
    openAt(docWith(['a']))
    const docA = assemblyHistory.doc()!
    const { view } = mount()
    act(() => { view.result.current.recordSessionEditForTest(docA, 'Set position') })
    useUnsavedChangesStore.getState().markSaved(hashSavedText(stringifyYaml(docA)))

    act(() => { view.result.current.cancelSession() })

    expect(assemblyHistory.doc()).toEqual(docA)
    expect(useUnsavedChangesStore.getState().dirty).toBe(false)
  })

  it('cancel after a mid-session save leaves the rewound doc dirty', () => {
    openAt(docWith(['a']))
    const docA = assemblyHistory.doc()!
    const { view } = mount()
    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 3)) })
    useUnsavedChangesStore.getState().markSaved()

    act(() => { view.result.current.cancelSession() })

    expect(assemblyHistory.doc()).toEqual(docA)
    expect(useUnsavedChangesStore.getState().dirty).toBe(true)
  })

  it('cancel after a save and a later edit still leaves the rewound doc dirty', () => {
    openAt(docWith(['a']))
    const { view } = mount()
    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 3)) })
    useUnsavedChangesStore.getState().markSaved()
    useUnsavedChangesStore.getState().setDirty(true)

    act(() => { view.result.current.cancelSession() })

    expect(useUnsavedChangesStore.getState().dirty).toBe(true)
  })

  it('cancel with no pinned session rewinds nothing', () => {
    openAt(docWith(['a']))
    const docA = assemblyHistory.doc()!
    const { docRef, setDoc, view } = mount()
    useUnsavedChangesStore.getState().setDirty(true)
    act(() => { view.result.current.commitSession() })
    act(() => { view.result.current.cancelSession() })
    expect(setDoc).not.toHaveBeenCalled()
    expect(docRef.current).toBe(docA)
    expect(useUnsavedChangesStore.getState().dirty).toBe(true)
  })

  it('committing on unmount folds a pending session into exactly one entry', () => {
    openAt(docWith(['a']))
    const { view } = mount()
    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 3)) })

    act(() => { view.result.current.commitSession() })
    expect(view.result.current.undoStack.map(e => e.label)).toEqual(['Set position'])
    expect(findInstance(assemblyHistory.doc()!, 'a')!.transform.tx).toBe(3)

    act(() => { view.result.current.commitSession() })
    expect(view.result.current.undoStack).toHaveLength(1)
    expect(view.result.current.redoStack).toHaveLength(0)
  })

  it('commit with a null docRef drops the pin and pushes nothing', () => {
    openAt(docWith(['a']))
    const { docRef, view } = mount()
    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 3)) })
    docRef.current = null

    act(() => { view.result.current.commitSession() })
    expect(view.result.current.undoStack).toHaveLength(0)
    expect(view.result.current.redoStack).toHaveLength(0)
  })

  it('cancel with a null docRef drops the pin and rewinds nothing', () => {
    openAt(docWith(['a']))
    const { docRef, setDoc, view } = mount()
    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 3)) })
    docRef.current = null
    setDoc.mockClear()

    act(() => { view.result.current.cancelSession() })
    expect(setDoc).not.toHaveBeenCalled()
    expect(view.result.current.undoStack).toHaveLength(0)
  })

  // The stale-pin bug: an external snapshot drops the edited subject and
  // force-closes the editor without going through cancelSession/commitSession.
  // The next mutate must commit that orphan pin as its own ordered entry.
  it('mutate after a force-closed editor commits the stale pin before its own step', () => {
    openAt(docWith(['a']))
    const { view } = mount()
    act(() => { useAssemblyStore.getState().openInstanceEditor('a') })
    act(() => { view.result.current.mutate('Set position', setPosition('a', 3)) })
    expect(view.result.current.undoStack).toHaveLength(0)

    act(() => {
      useAssemblyStore.getState().setSnapshot({ ...useAssemblyStore.getState(), doc: docWith([]) })
    })
    expect(useAssemblyStore.getState().editingSubject).toEqual({ kind: 'none' })

    act(() => { view.result.current.mutateOneShot('Add part', addPart('b')) })

    expect(view.result.current.undoStack.map(e => e.label)).toEqual(['Set position', 'Add part'])
    act(() => { view.result.current.commitSession() })
    expect(view.result.current.undoStack).toHaveLength(2)
  })

  // Driven through the store's real delete/drag funnels, so the labels and
  // pre-docs come from production code.
  it('delete mate then gizmo drag: two undos revert both, each requesting a re-solve', () => {
    const initial: AssemblyDoc = {
      kind: 'assembly',
      features: [
        { id: 'fp1', kind: 'part_instance', instance: {
          handle: 'p1', doc_id: 'd1', doc_rev: 1, transform: { ...IDENTITY_TRANSFORM }, visible: true,
        } },
        { id: 'm1', kind: 'mate', mate: {
          kind: 'fixed', ref_a: { part: 'p1', anchor: 'a1' }, ref_b: { part: 'p1', anchor: 'a2' },
        } },
      ],
    }
    openAt(initial)
    const requestSolve = vi.fn()
    const { docRef, view } = mount(requestSolve)
    const pageMutate = (_label: string, mutation: AssemblyMutationWire) => {
      const changed = assemblyHistory.oneShot(mutation)
      if (changed) {
        const doc = assemblyHistory.doc()!
        docRef.current = doc
        useAssemblyStore.getState().setSnapshot({ ...useAssemblyStore.getState(), doc })
      }
      return changed
    }
    setAssemblyCallbacks({ mutateDoc: pageMutate, mutateDocSession: pageMutate, requestSolve })
    useAssemblyStore.getState().setSnapshot({ ...DEFAULT_ASSEMBLY_EDITOR_DATA, doc: initial })

    act(() => {
      useAssemblyStore.getState().selectMate('m1')
      useAssemblyStore.getState().deleteSelected()
    })
    act(() => {
      const s = useAssemblyStore.getState()
      s.beginPartManipulation('p1')
      s.dragPartTranslate([3, 0, 0])
      useAssemblyStore.getState().setDragSolvedPose({ ...IDENTITY_TRANSFORM, tx: 3 })
      s.endPartManipulation()
    })

    expect(view.result.current.undoStack.map(e => e.label)).toEqual(['Delete mate', 'Move part'])
    expect(findMate(assemblyHistory.doc()!, 'm1')).toBeUndefined()
    expect(findInstance(assemblyHistory.doc()!, 'p1')!.transform.tx).toBeCloseTo(3, 9)

    const solvesAfterOps = requestSolve.mock.calls.length
    act(() => { view.result.current.handleUndo() })
    expect(findInstance(assemblyHistory.doc()!, 'p1')!.transform.tx).toBeCloseTo(0, 9)
    expect(findMate(assemblyHistory.doc()!, 'm1')).toBeUndefined()
    expect(requestSolve.mock.calls.length).toBe(solvesAfterOps + 1)

    act(() => { view.result.current.handleUndo() })
    expect(findMate(assemblyHistory.doc()!, 'm1')).toBeDefined()
    expect(requestSolve.mock.calls.length).toBe(solvesAfterOps + 2)
  })

  it('a committed gizmo rotation pushes one entry and undo reverts the quaternion', () => {
    const initial = docWith(['p1'])
    openAt(initial)
    const requestSolve = vi.fn()
    const { docRef, view } = mount(requestSolve)
    const pageMutate = (_label: string, mutation: AssemblyMutationWire) => {
      const changed = assemblyHistory.oneShot(mutation)
      if (changed) {
        const doc = assemblyHistory.doc()!
        docRef.current = doc
        useAssemblyStore.getState().setSnapshot({ ...useAssemblyStore.getState(), doc })
      }
      return changed
    }
    setAssemblyCallbacks({ mutateDoc: pageMutate, mutateDocSession: pageMutate, requestSolve })
    useAssemblyStore.getState().setSnapshot({ ...DEFAULT_ASSEMBLY_EDITOR_DATA, doc: initial })

    act(() => {
      const s = useAssemblyStore.getState()
      s.beginPartManipulation('p1')
      s.setGizmoDrag({ kind: 'ring', axis: 'z', datum: 0, swing: 0, snapped: false, snapArmed: true })
      s.rotatePartGizmo([0, 0, 1], Math.PI / 2)
      useAssemblyStore.getState().setDragSolvedPose({
        ...IDENTITY_TRANSFORM, qz: Math.SQRT1_2, qw: Math.SQRT1_2,
      })
      s.endPartManipulation()
    })

    expect(view.result.current.undoStack.map(e => e.label)).toEqual(['Move part'])
    expect(findInstance(assemblyHistory.doc()!, 'p1')!.transform.qz).toBeCloseTo(Math.SQRT1_2, 9)

    act(() => { view.result.current.handleUndo() })
    expect(findInstance(assemblyHistory.doc()!, 'p1')!.transform).toEqual(IDENTITY_TRANSFORM)
  })
})
