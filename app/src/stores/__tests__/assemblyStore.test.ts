import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { AssemblyDoc, PartInstance, Transform3D } from '@/types/cad'
import {
  useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA, createDefaultAssemblyEditorData, sameInstances,
} from '@/stores/assemblyStore'
import { partInstances, setBuiltinVisible } from '@/utils/assemblyMutations'
import { ASSEMBLY_TOP_ID } from '@/utils/assemblyBuiltins'
import { readRowSelection } from '@/utils/assemblySelection'
import { getAssemblyPartGroups } from '@/utils/assemblyRender'

const FAILED_STATUS = {
  verdict: 'failed' as const,
  residualNorm: 0, rank: 0, dof: 0, iters: 0,
  error: 'boom', mates: {}, parts: {},
}

describe('assemblyStore', () => {
  beforeEach(() => {
    useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
    useAssemblyStore.getState().selectPart(null)
    useAssemblyStore.setState({ solveStatus: null, solveApplied: 0 })
    // Everything from the two calls above down is store-owned, so setSnapshot
    // does not reset it; clear explicitly to keep the tests isolated.
    useAssemblyStore.getState().clearSelection()
    useAssemblyStore.getState().setHoveredEntity(null)
  })

  it('default state has empty fields and null doc', () => {
    const state = useAssemblyStore.getState()
    expect(state.doc).toBeNull()
    expect(state.instances).toEqual([])
    expect(state.mates).toEqual([])
    expect(state.transforms).toEqual({})
    expect(state.subject).toBeNull()
    expect(state.solveStatus).toBeNull()
  })

  // `subject` stands in for the whole STORE_OWNED_FIELDS mechanic
  // here: the page rebuilds the snapshot from the document on every doc change,
  // and a field the store owns must survive that. The specimen used to be
  // `activePartHandle`, which was deleted as vestigial; picking another owned
  // field keeps the mechanic covered rather than losing it with the field.
  // The solve lifecycle fields are pinned explicitly: they were the last two
  // data fields missing from the list, and DEFAULT carries their idle values,
  // so only ownership stops a snapshot from clearing them mid-solve.
  it('setSnapshot replaces mirrored fields but preserves owned fields', () => {
    const { getState } = useAssemblyStore
    getState().selectPart('part-1', { from: 'viewport' })
    useAssemblyStore.setState({ solveStatus: FAILED_STATUS })
    getState().setSnapshot({
      ...DEFAULT_ASSEMBLY_EDITOR_DATA,
      doc: { kind: 'assembly', features: [] },
      subject: null,
    })
    // subject is a store-owned field, preserved from setter.
    expect(getState().subject).toEqual({ kind: 'part', handle: 'part-1', from: 'viewport' })
    // The snapshot's own null must not win over the setter.
    expect(getState().solveStatus).toBe(FAILED_STATUS)
    expect(getState().doc).toEqual({ kind: 'assembly', features: [] })
  })

  // resetTransientAssemblyState is what both unmount (AssemblyEditor) and a
  // document load (useAssemblyDoc) run, so it is where a stale solveStatus now
  // actually gets cleared once setSnapshot no longer touches it. History is
  // deliberately out of its sweep; clearAssemblyHistory owns the stacks.
  it('resetTransientAssemblyState clears the solve status but leaves the stacks alone', () => {
    const { getState } = useAssemblyStore
    const entry = { label: 'Add part' as const, doc: { kind: 'assembly' as const, features: [] } }
    const undoStack = [entry]
    const redoStack = [entry]
    useAssemblyStore.setState({ undoStack, redoStack })
    useAssemblyStore.setState({ solveStatus: FAILED_STATUS })

    getState().resetTransientAssemblyState()

    expect(getState().solveStatus).toBeNull()
    // Reference identity: the reset did not rebuild the arrays either.
    expect(getState().undoStack).toBe(undoStack)
    expect(getState().redoStack).toBe(redoStack)
  })

  // The module-level defaults used to be handed out by reference: the store
  // create() seed and resetTransientAssemblyState both returned the same
  // `entitySelection` Set, so the first in-place add would have poisoned every
  // later document in the tab (and every later test in this file). The factory
  // mints fresh containers per call; this pins that no shared Set survives.
  describe('fresh default containers', () => {
    it('mints a distinct entitySelection on every call', () => {
      const first = createDefaultAssemblyEditorData().entitySelection
      const second = createDefaultAssemblyEditorData().entitySelection
      expect(first).not.toBe(second)
    })

    it('resetTransientAssemblyState never hands out the shared default Set', () => {
      const { getState } = useAssemblyStore
      getState().resetTransientAssemblyState()
      const first = getState().entitySelection
      getState().resetTransientAssemblyState()
      const second = getState().entitySelection
      expect(first).not.toBe(second)
      expect(first).not.toBe(DEFAULT_ASSEMBLY_EDITOR_DATA.entitySelection)
      expect(second).not.toBe(DEFAULT_ASSEMBLY_EDITOR_DATA.entitySelection)
      // Mutating one reset's Set cannot reach the other or the constant.
      first.add('x')
      expect(second.has('x')).toBe(false)
      expect(DEFAULT_ASSEMBLY_EDITOR_DATA.entitySelection.has('x')).toBe(false)
    })
  })

  it('selectPart survives a snapshot that names a different subject', () => {
    const { getState } = useAssemblyStore
    getState().selectPart('abc')
    expect(getState().subject).toEqual({ kind: 'part', handle: 'abc', from: 'tree' })
    // setSnapshot should not overwrite
    getState().setSnapshot({
      ...DEFAULT_ASSEMBLY_EDITOR_DATA,
      subject: { kind: 'mate', id: 'ignored' },
    })
    expect(getState().subject).toEqual({ kind: 'part', handle: 'abc', from: 'tree' })
  })

  it('setSolveResult stores the solve status', () => {
    const { getState } = useAssemblyStore
    expect(getState().solveStatus).toBeNull()
    getState().setSolveResult({
      transforms: {}, parts: {}, edgeCurves: {}, entityMateRefs: {},
      localAnchors: {}, pickGeometry: [], solveStatus: FAILED_STATUS,
    })
    expect(getState().solveStatus).toBe(FAILED_STATUS)
  })

  it('round-trips a full AssemblyDoc through setSnapshot', () => {
    const { getState } = useAssemblyStore
    const doc = {
      kind: 'assembly' as const,
      features: [
        { id: 'feat1', kind: 'part_instance' as const, instance: { handle: 'h1', doc_id: 'd1', doc_rev: 3, transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 } } },
        { id: 'feat2', kind: 'mate' as const, mate: { kind: 'fixed' as const, ref_a: { part: 'h1', anchor: 'a1' }, ref_b: { part: 'h2', anchor: 'a2' } } },
      ],
    }
    getState().setSnapshot({
      ...DEFAULT_ASSEMBLY_EDITOR_DATA,
      doc,
      instances: [doc.features[0].instance!],
      mates: [{ id: doc.features[1].id, mate: doc.features[1].mate! }],
    })
    expect(getState().doc).toEqual(doc)
    expect(getState().instances).toHaveLength(1)
    expect(getState().instances[0].handle).toBe('h1')
    expect(getState().mates).toHaveLength(1)
    expect(getState().mates[0].id).toBe('feat2')
    expect(getState().mates[0].mate.kind).toBe('fixed')
  })

  it('reset via DEFAULT_ASSEMBLY_EDITOR_DATA clears mirrored fields', () => {
    const { getState } = useAssemblyStore
    getState().setSnapshot({
      ...DEFAULT_ASSEMBLY_EDITOR_DATA,
      doc: { kind: 'assembly', features: [] },
      instances: [{ handle: 'h1', doc_id: 'd1', doc_rev: 1, transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 } }],
    })
    getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
    expect(getState().doc).toBeNull()
    expect(getState().instances).toEqual([])
  })

  // Identity, not content, is what this section is about. The page rebuilds the
  // whole snapshot from the document on every doc change, so `instances` arrives
  // as a fresh array whether or not a part moved. Downstream, the viewport's
  // `groups` memo is keyed on that array, and re-running it mints a new render
  // item for every body of every part -- for an edit that touched no part at all.
  describe('instances identity across snapshots', () => {
    const INSTANCE: PartInstance = {
      handle: 'h1', doc_id: 'd1', doc_rev: 1,
      transform: { tx: 1, ty: 2, tz: 3, qx: 0, qy: 0, qz: 0, qw: 1 },
    }
    const snapshotWith = (instances: PartInstance[], doc: AssemblyDoc | null = null) => ({
      ...DEFAULT_ASSEMBLY_EDITOR_DATA, doc, instances,
    })

    it('keeps the held array when a rebuilt snapshot describes the same parts', () => {
      const { getState } = useAssemblyStore
      getState().setSnapshot(snapshotWith([INSTANCE]))
      const held = getState().instances

      // Deep-equal but freshly constructed, down to the transform object: this
      // is what a doc edit elsewhere in the document produces.
      getState().setSnapshot(snapshotWith([{ ...INSTANCE, transform: { ...INSTANCE.transform } }]))

      expect(getState().instances).toBe(held)
    })

    it('takes the new array as soon as any part actually differs', () => {
      const { getState } = useAssemblyStore
      getState().setSnapshot(snapshotWith([INSTANCE]))
      const held = getState().instances

      getState().setSnapshot(snapshotWith([{ ...INSTANCE, handle: 'h2' }]))
      expect(getState().instances).not.toBe(held)
      expect(getState().instances[0].handle).toBe('h2')

      // ...and for a pose change, which is the one a shallow handle compare
      // would miss.
      const moved = getState().instances
      getState().setSnapshot(snapshotWith([
        { ...INSTANCE, handle: 'h2', transform: { ...INSTANCE.transform, tx: 99 } },
      ]))
      expect(getState().instances).not.toBe(moved)
    })

    it('adding or removing a part is never mistaken for no change', () => {
      const { getState } = useAssemblyStore
      getState().setSnapshot(snapshotWith([INSTANCE]))
      const held = getState().instances
      getState().setSnapshot(snapshotWith([INSTANCE, { ...INSTANCE, handle: 'h2' }]))
      expect(getState().instances).not.toBe(held)
    })

    // The regression the whole mechanism exists for, driven through the real
    // mutation rather than through React: showing a built-in plane rewrites the
    // doc and therefore the snapshot, but it moves no part.
    it('a builtin visibility flip does not disturb the instances reference', () => {
      const { getState } = useAssemblyStore
      const doc: AssemblyDoc = {
        kind: 'assembly',
        features: [
          { id: ASSEMBLY_TOP_ID, kind: 'plane' },
          { id: 'f1', kind: 'part_instance', instance: INSTANCE },
        ],
      }
      getState().setSnapshot(snapshotWith(partInstances(doc), doc))
      const held = getState().instances

      const flipped = setBuiltinVisible(doc, ASSEMBLY_TOP_ID, true)
      expect(flipped).not.toBe(doc)  // the doc really did change
      getState().setSnapshot(snapshotWith(partInstances(flipped), flipped))

      expect(getState().doc).toBe(flipped)
      expect(getState().instances).toBe(held)
    })
  })

  describe('subject origin', () => {
    it('records a viewport pick without tinting its render group', () => {
      const { getState } = useAssemblyStore
      getState().selectPart('p1', { from: 'viewport' })
      expect(getState().subject).toEqual({ kind: 'part', handle: 'p1', from: 'viewport' })
      expect([...readRowSelection(getState().rowSelection, 'part')]).toEqual(['p1'])
      const mesh = { vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), faces: new Uint32Array([0, 1, 2]) }
      const subject = getState().subject
      const groups = getAssemblyPartGroups(
        { 'p1:body_0': { id: 'p1:body_0', created_by: 'p1', modified_by: [], mesh } },
        [{ handle: 'p1', doc_id: 'd1', doc_rev: 1, transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 } }],
        null,
        new Set(['p1']),
        {},
        { subjectFrom: subject?.kind === 'part' ? subject.from : undefined },
      )
      expect(groups[0].selected).toBe(false)
    })

    it('promotes a viewport subject to tree on a tree click and tints it', () => {
      const { getState } = useAssemblyStore
      getState().selectPart('p1', { from: 'viewport' })
      getState().selectPart('p1')
      expect(getState().subject).toEqual({ kind: 'part', handle: 'p1', from: 'tree' })
      const mesh = { vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), faces: new Uint32Array([0, 1, 2]) }
      const groups = getAssemblyPartGroups(
        { 'p1:body_0': { id: 'p1:body_0', created_by: 'p1', modified_by: [], mesh } },
        [{ handle: 'p1', doc_id: 'd1', doc_rev: 1, transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 } }],
        null,
        new Set(['p1']),
        {},
        { subjectFrom: 'tree' },
      )
      expect(groups[0].selected).toBe(true)
    })

    it('clears both the subject and row selection with null', () => {
      const { getState } = useAssemblyStore
      getState().selectPart('p1', { from: 'viewport' })
      getState().selectPart(null)
      expect(getState().subject).toBeNull()
      expect(getState().rowSelection).toBeNull()
    })
  })

  // `sameInstances` decides whether the whole render tree keeps its identities,
  // and it does that by naming PartInstance's fields one at a time. A field
  // added to the type later would compile clean and simply go uncompared, which
  // shows up as a part drawn at a stale value with no error anywhere -- the
  // quietest possible failure. The two tables below are the compile-time link
  // that stops it: both are keyed on `keyof Required<...>`, so a new field fails
  // to typecheck until it has an entry here, and the loop then fails until
  // `sameInstances` actually looks at it.
  describe('sameInstances field coverage', () => {
    const FULL: Required<PartInstance> = {
      handle: 'h1', doc_id: 'd1', part_id: 'body_1', doc_rev: 1, visible: true, fixed: true,
      transform: { tx: 1, ty: 2, tz: 3, qx: 0.1, qy: 0.2, qz: 0.3, qw: 0.9 },
    }
    const withPose = (patch: Partial<Transform3D>): PartInstance => (
      { ...FULL, transform: { ...FULL.transform, ...patch } }
    )

    const DIFFERS_BY: Record<keyof Required<PartInstance>, PartInstance> = {
      handle: { ...FULL, handle: 'h2' },
      doc_id: { ...FULL, doc_id: 'd2' },
      part_id: { ...FULL, part_id: 'body_2' },
      doc_rev: { ...FULL, doc_rev: 2 },
      visible: { ...FULL, visible: false },
      fixed: { ...FULL, fixed: false },
      transform: withPose({ tx: 99 }),
    }

    const POSE_DIFFERS_BY: Record<keyof Transform3D, PartInstance> = {
      tx: withPose({ tx: 99 }), ty: withPose({ ty: 99 }), tz: withPose({ tz: 99 }),
      qx: withPose({ qx: 0.9 }), qy: withPose({ qy: 0.9 }),
      qz: withPose({ qz: 0.9 }), qw: withPose({ qw: 0.1 }),
    }

    it('reports a difference in any field of PartInstance', () => {
      for (const [field, changed] of Object.entries(DIFFERS_BY)) {
        expect(sameInstances([FULL], [changed]), `${field} is not compared`).toBe(false)
      }
    })

    it('reports a difference in any component of the pose', () => {
      for (const [component, changed] of Object.entries(POSE_DIFFERS_BY)) {
        expect(sameInstances([FULL], [changed]), `transform.${component} is not compared`).toBe(false)
      }
    })

    // The other half: an absent optional field and an explicit `false` are not
    // the same document, so they must not compare equal. Erring this way only
    // ever costs a redundant re-render; erring the other way draws stale parts.
    it('does not conflate an absent optional field with a false one', () => {
      const { visible: _visible, ...withoutVisible } = FULL
      expect(sameInstances([FULL], [{ ...withoutVisible, visible: false }])).toBe(false)
      expect(sameInstances([withoutVisible], [{ ...withoutVisible }])).toBe(true)
    })
  })

  describe('B-rep selection', () => {
    const EMPTY_SOLVE = {
      transforms: {}, parts: {}, edgeCurves: {}, entityMateRefs: {},
      localAnchors: {}, pickGeometry: [], solveStatus: null,
    }

    it('toggleSelection adds then removes an entity key', () => {
      const { getState } = useAssemblyStore
      getState().toggleSelection('P|0|face|2')
      expect([...getState().entitySelection]).toEqual(['P|0|face|2'])
      getState().toggleSelection('P|0|face|2')
      expect(getState().entitySelection.size).toBe(0)
    })

    it('accumulates multiple selected entities', () => {
      const { getState } = useAssemblyStore
      getState().toggleSelection('a')
      getState().toggleSelection('b')
      expect(getState().entitySelection).toEqual(new Set(['a', 'b']))
    })

    it('clearSelection empties the set', () => {
      const { getState } = useAssemblyStore
      getState().toggleSelection('a')
      getState().clearSelection()
      expect(getState().entitySelection.size).toBe(0)
    })

    it('setHoveredEntity is a no-op when the key is unchanged', () => {
      const { getState } = useAssemblyStore
      getState().setHoveredEntity('a')
      const first = getState().entitySelection  // any stable ref to detect a re-set
      getState().setHoveredEntity('a')
      expect(getState().hoveredEntity).toBe('a')
      expect(getState().entitySelection).toBe(first)
    })

    // A hover that lands on the same entity is the resting case, and the store
    // must stay silent: the pointer moves fire this on every frame.
    it('setHoveredEntity does not notify subscribers when the key is unchanged', () => {
      const { getState } = useAssemblyStore
      getState().setHoveredEntity('a')
      const listener = vi.fn()
      const unsubscribe = useAssemblyStore.subscribe(listener)
      getState().setHoveredEntity('a')
      unsubscribe()
      expect(listener).not.toHaveBeenCalled()
    })

    it('clearSelection does not notify subscribers when nothing is selected', () => {
      const { getState } = useAssemblyStore
      getState().clearSelection()
      const listener = vi.fn()
      const unsubscribe = useAssemblyStore.subscribe(listener)
      getState().clearSelection()
      unsubscribe()
      expect(listener).not.toHaveBeenCalled()
    })

    it('a re-solve clears selection and hover (positional keys renumber)', () => {
      const { getState } = useAssemblyStore
      getState().toggleSelection('P|0|face|2')
      getState().setHoveredEntity('P|0|edge|1')
      getState().setSolveResult(EMPTY_SOLVE)
      expect(getState().entitySelection.size).toBe(0)
      expect(getState().hoveredEntity).toBeNull()
    })
  })

  // The viewport's menu lives here so the page can draw it without threading
  // state through the viewport. It stores the SUBJECT, not the items, so an item
  // label behind an open menu is re-resolved on render.
  describe('context menu slice', () => {
    it('opens on a position and subject, and closes', () => {
      const { getState } = useAssemblyStore
      getState().openContextMenu([40, 60], { kind: 'part', handle: 'P' })
      expect(getState().contextMenu).toEqual({
        position: [40, 60],
        subject: { kind: 'part', handle: 'P' },
      })
      getState().closeContextMenu()
      expect(getState().contextMenu).toBeNull()
    })

    it('is store-owned, so a snapshot landing behind it does not close it', () => {
      const { getState } = useAssemblyStore
      getState().openContextMenu([1, 2], { kind: 'part', handle: 'P' })
      getState().setSnapshot({ ...DEFAULT_ASSEMBLY_EDITOR_DATA, doc: { kind: 'assembly', features: [] } })
      expect(getState().contextMenu?.subject).toEqual({ kind: 'part', handle: 'P' })
    })

    it('is cleared by the transient reset that a document swap runs', () => {
      const { getState } = useAssemblyStore
      getState().openContextMenu([1, 2], { kind: 'part', handle: 'P' })
      getState().resetTransientAssemblyState()
      expect(getState().contextMenu).toBeNull()
    })
  })

  describe('applied solve marker', () => {
    const EMPTY_SOLVE = {
      transforms: {}, parts: {}, edgeCurves: {}, entityMateRefs: {},
      localAnchors: {}, pickGeometry: [], solveStatus: null,
    }
    const solvedPart = {
      'p1:part_0': { id: 'p1:part_0', created_by: 'p1', modified_by: [], mesh: { vertices: new Float32Array([0, 0, 0, 1, 1, 1]) } },
    }

    it('setSolveResult increments solveApplied in the same update that writes parts', () => {
      const { getState } = useAssemblyStore
      const listener = vi.fn()
      const unsubscribe = useAssemblyStore.subscribe(listener)
      getState().setSolveResult({ ...EMPTY_SOLVE, parts: solvedPart as never })
      unsubscribe()

      expect(listener).toHaveBeenCalledTimes(1)
      const [next, prev] = listener.mock.calls[0]
      expect(prev.solveApplied).toBe(0)
      expect(next.solveApplied).toBe(1)
      expect(next.parts).toBe(solvedPart as never)
      expect(getState().solveApplied).toBe(1)
    })

    it('setDragSolveResult leaves the applied marker unchanged', () => {
      const { getState } = useAssemblyStore
      getState().setSolveResult(EMPTY_SOLVE)
      getState().setDragSolveResult({ ...EMPTY_SOLVE, parts: solvedPart as never })
      expect(getState().solveApplied).toBe(1)
    })

    it('the undo/redo interaction reset keeps the applied marker', () => {
      const { getState } = useAssemblyStore
      getState().setSolveResult({ ...EMPTY_SOLVE, parts: solvedPart as never })
      getState().selectPart('p1')
      getState().resetTransientInteractionState()

      expect(getState().subject).toBeNull()
      expect(getState().solveApplied).toBe(1)
    })

    it('a snapshot merge cannot clobber the marker and a document reset clears it', () => {
      const { getState } = useAssemblyStore
      useAssemblyStore.setState({ solveApplied: 3 })
      getState().setSnapshot({ ...DEFAULT_ASSEMBLY_EDITOR_DATA, solveApplied: 0 })
      expect(getState().solveApplied).toBe(3)

      // A fresh document starts at zero, and a live drag tick before its first
      // full solve does not arm anything.
      getState().resetTransientAssemblyState()
      expect(getState().solveApplied).toBe(0)
      getState().setDragSolveResult({ ...EMPTY_SOLVE, parts: solvedPart as never })
      expect(getState().solveApplied).toBe(0)
    })
  })

  it('Show flat is view state: no document change and no undo entry', () => {
    const doc = { version: 1, kind: 'assembly', features: [] } as unknown as AssemblyDoc
    useAssemblyStore.getState().setSnapshot({
      ...createDefaultAssemblyEditorData(),
      doc,
      undoStack: [{ doc, label: 'before' }],
    })
    const before = useAssemblyStore.getState()
    useAssemblyStore.getState().toggleInstanceFlat('inst_1')
    const after = useAssemblyStore.getState()
    expect(after.flatInstances.has('inst_1')).toBe(true)
    expect(after.doc).toBe(before.doc)
    expect(after.undoStack).toBe(before.undoStack)
    useAssemblyStore.getState().toggleInstanceFlat('inst_1')
    expect(useAssemblyStore.getState().flatInstances.has('inst_1')).toBe(false)
  })
})
