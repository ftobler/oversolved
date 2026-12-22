// Stage 6d: the store-level manipulation state machine. Viewport-free: the
// viewport only ever feeds it pointer deltas.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { AssemblyDoc, PartResult, PartInstance, Transform3D } from '@/types/cad'
import {
  useAssemblyStore,
  setAssemblyCallbacks,
  DEFAULT_ASSEMBLY_EDITOR_DATA,
} from '@/stores/assemblyStore'
import { findInstance } from '@/utils/assemblyMutations'
import { getAssemblyPartGroups } from '@/utils/assemblyRender'
import { triadTargetPose } from '@/utils/partManipulation'
import {
  composeTransforms, IDENTITY_TRANSFORM, makeTransform, rotateVector, transformsEqual,
} from '@/utils/transform3d'
import { applyAssemblyWire } from '@/testing/assemblyWireApply'

const HALF_PI = Math.PI / 2

function instance(handle: string, extra: Partial<PartInstance> = {}): PartInstance {
  return { handle, doc_id: `doc-${handle}`, doc_rev: 1, transform: { ...IDENTITY_TRANSFORM }, ...extra }
}

/** A one-triangle body, enough for the render path to emit a group for `handle`. */
function solvedPart(handle: string): PartResult {
  return {
    id: `${handle}:body_0`,
    created_by: handle,
    modified_by: [],
    mesh: { vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), faces: new Uint32Array([0, 1, 2]) },
  }
}

function docWith(...instances: PartInstance[]): AssemblyDoc {
  return {
    kind: 'assembly',
    features: instances.map((inst, i) => ({ id: `f${i}`, kind: 'part_instance' as const, instance: inst })),
  }
}

/**
 * What the screen actually shows for `handle`: the render path's group offset
 * applied over vertices baked at `baked`, which is the pose the last solve to
 * touch this part left in its mesh.
 */
function drawnPose(handle: string, baked: Transform3D): Transform3D {
  const { manipulation, settlingOffsets } = useAssemblyStore.getState()
  const group = getAssemblyPartGroups(
    { [`${handle}:body_0`]: solvedPart(handle) },
    [instance(handle)],
    manipulation,
    new Set(),
    settlingOffsets,
  )[0]
  return composeTransforms(makeTransform(group.position, group.quaternion), baked)
}

/** Stands in for the AssemblyEditor: owns the doc, counts re-solves. */
function mountHost(initial: AssemblyDoc) {
  const requestSolve = vi.fn()
  const host = { doc: initial }
  // Every committed mutation is a potential undo step; the page's mutate pushes
  // the pre-doc, so the harness records it the same way for drag-undo tests.
  const pushes: Array<{ doc: AssemblyDoc; label: string }> = []
  setAssemblyCallbacks({
    mutateDoc: (label, mutation) => {
      pushes.push({ doc: host.doc, label })
      host.doc = applyAssemblyWire(host.doc, mutation)
      return true
    },
    mutateDocSession: (label, mutation) => {
      pushes.push({ doc: host.doc, label })
      host.doc = applyAssemblyWire(host.doc, mutation)
      return true
    },
    requestSolve,
  })
  useAssemblyStore.getState().setSnapshot({ ...DEFAULT_ASSEMBLY_EDITOR_DATA, doc: initial })
  return { host, requestSolve, pushes }
}

describe('assemblyStore part manipulation', () => {
  beforeEach(() => {
    useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
    useAssemblyStore.getState().cancelPartManipulation()
    // Store-owned, so setSnapshot preserves them: a committed drag would
    // otherwise carry its offset, and its pick-buffer base pose, into the next
    // test.
    useAssemblyStore.setState({ settlingOffsets: {}, pickGeometryPose: {}, solveStatus: null })
    setAssemblyCallbacks(null)
  })

  it('each drag move re-solves live and the commit writes the landed solve', () => {
    const { host, requestSolve } = mountHost(docWith(instance('p1'), instance('p2')))
    const s = useAssemblyStore.getState()

    expect(s.beginPartManipulation('p1')).toBe(true)
    s.dragPartTranslate([1, 0, 0])
    s.dragPartTranslate([3, 4, 0])  // pointer moved on; deltas are seed-relative
    expect(requestSolve).toHaveBeenCalledTimes(2)  // one live solve per move

    // The live solve lands on the requested target; only then does current move.
    const manipulation = useAssemblyStore.getState().manipulation!
    useAssemblyStore.getState().setDragSolvedPose(
      triadTargetPose(manipulation),
    )
    useAssemblyStore.getState().endPartManipulation()

    expect(requestSolve).toHaveBeenCalledTimes(3)  // plus the final commit solve
    expect(findInstance(host.doc, 'p1')!.transform).toMatchObject({ tx: 3, ty: 4, tz: 0 })
    expect(findInstance(host.doc, 'p2')!.transform).toEqual(IDENTITY_TRANSFORM)
    expect(useAssemblyStore.getState().manipulation).toBeNull()
  })

  it('commit bakes each follower solved pose into its seed, not just the grabbed part', () => {
    const { host } = mountHost(docWith(instance('p1'), instance('p2')))
    // A prior solve left p2 (a follower) displayed away from its placement seed.
    useAssemblyStore.getState().setSnapshot({
      ...useAssemblyStore.getState(),
      transforms: {
        p1: { ...IDENTITY_TRANSFORM },
        p2: { ...IDENTITY_TRANSFORM, tx: 20, ty: 0, tz: 0 },
      },
    })
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.dragPartTranslate([3, 0, 0])
    const manipulation = useAssemblyStore.getState().manipulation!
    useAssemblyStore.getState().setDragSolvedPose(
      triadTargetPose(manipulation),
    )
    useAssemblyStore.getState().endPartManipulation()

    // The grabbed part lands its dragged pose; the follower's seed is refreshed
    // to its solved pose so the pointer-up solve does not restart from a stale
    // placement seed.
    expect(findInstance(host.doc, 'p1')!.transform).toMatchObject({ tx: 3 })
    expect(findInstance(host.doc, 'p2')!.transform).toMatchObject({ tx: 20 })
  })

  // The seed is the DOC pose, but a mate can have pulled the part away from it,
  // and the viewport draws the grabbed part at (drag delta) over its SOLVED pose.
  // Committing `session.current` (delta over the seed) would drop the part back
  // by exactly (solved - seed) the instant the pointer is released.
  it('commits the grabbed part where the viewport drew it, not delta over the stale seed', () => {
    const { host } = mountHost(docWith(instance('p1'), instance('p2')))
    // A mate pulled p1 10mm off its placement seed on the last full solve.
    const solvedP1 = { ...IDENTITY_TRANSFORM, tx: 10 }
    useAssemblyStore.getState().setSnapshot({
      ...useAssemblyStore.getState(),
      transforms: { p1: solvedP1, p2: { ...IDENTITY_TRANSFORM, tx: 20 } },
    })
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.dragPartTranslate([3, 0, 0])
    // The live solve returns the requested pose carried over the solved pose.
    useAssemblyStore.getState().setDragSolvedPose({ ...IDENTITY_TRANSFORM, tx: 13 })

    // What the screen actually shows: the group offset the render path emits,
    // applied over vertices already baked at the solved pose.
    const manipulation = useAssemblyStore.getState().manipulation!
    const group = getAssemblyPartGroups(
      { 'p1:body_0': solvedPart('p1') },
      [instance('p1')],
      manipulation,
      new Set(),
    )[0]
    const drawn = composeTransforms(makeTransform(group.position, group.quaternion), solvedP1)

    useAssemblyStore.getState().endPartManipulation()

    expect(drawn.tx).toBeCloseTo(13, 9)  // guards the derivation itself
    expect(findInstance(host.doc, 'p1')!.transform).toMatchObject({ tx: drawn.tx, ty: drawn.ty, tz: drawn.tz })
  })

  // The commit reaches the doc a solve round trip before the bodies are re-meshed
  // at the new pose. Dropping the render offset on pointer-up drew the part back
  // at its pre-drag mesh for that whole window: the snap-back the user sees.
  it('keeps the part drawn where it was dropped until the solve re-bakes it', () => {
    mountHost(docWith(instance('p1')))
    const solvedP1 = { ...IDENTITY_TRANSFORM, tx: 10 }
    useAssemblyStore.getState().setSnapshot({
      ...useAssemblyStore.getState(),
      transforms: { p1: solvedP1 },
    })
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.dragPartTranslate([3, 0, 0])
    useAssemblyStore.getState().setDragSolvedPose({ ...IDENTITY_TRANSFORM, tx: 13 })
    useAssemblyStore.getState().endPartManipulation()

    const drawnAfterRelease = drawnPose('p1', solvedP1)
    expect(drawnAfterRelease.tx).toBeCloseTo(13, 9)  // not back at the solved 10

    // The solve returns with the body baked at its committed pose; the offset it
    // stood in for is retired, or the part would render 3mm past the drop.
    useAssemblyStore.getState().setSolveResult({
      transforms: { p1: { ...IDENTITY_TRANSFORM, tx: 13 } },
      parts: {}, edgeCurves: {}, entityMateRefs: {}, localAnchors: {}, pickGeometry: [], solveStatus: null,
    })
    expect(useAssemblyStore.getState().settlingOffsets).toEqual({})
    expect(drawnPose('p1', { ...IDENTITY_TRANSFORM, tx: 13 }).tx).toBeCloseTo(13, 9)
  })

  // Grabbing again before the pointer-up solve lands means the mesh is still
  // baked two poses back: the new drag has to ride on the offset it owes, and
  // the commit has to compose against the drawn pose, not the stale solved one.
  it('a second drag before the solve returns stacks on the offset still owed', () => {
    const { host } = mountHost(docWith(instance('p1')))
    useAssemblyStore.getState().setSnapshot({
      ...useAssemblyStore.getState(),
      transforms: { p1: { ...IDENTITY_TRANSFORM } },
    })

    useAssemblyStore.getState().beginPartManipulation('p1')
    useAssemblyStore.getState().dragPartTranslate([3, 0, 0])
    const first = useAssemblyStore.getState().manipulation!
    useAssemblyStore.getState().setDragSolvedPose(
      triadTargetPose(first),
    )
    useAssemblyStore.getState().endPartManipulation()

    useAssemblyStore.getState().beginPartManipulation('p1')
    useAssemblyStore.getState().dragPartTranslate([0, 5, 0])
    // The second live solve carries the new request over the settled pose.
    const second = useAssemblyStore.getState().manipulation!
    useAssemblyStore.getState().setDragSolvedPose(
      triadTargetPose(second),
    )
    expect(drawnPose('p1', IDENTITY_TRANSFORM)).toMatchObject({ tx: 3, ty: 5 })

    useAssemblyStore.getState().endPartManipulation()
    expect(findInstance(host.doc, 'p1')!.transform).toMatchObject({ tx: 3, ty: 5, tz: 0 })
    expect(drawnPose('p1', IDENTITY_TRANSFORM)).toMatchObject({ tx: 3, ty: 5 })
  })

  it('gizmo rotation composes onto the instance quaternion and re-solves live then on commit', () => {
    const { host, requestSolve } = mountHost(docWith(instance('p1')))
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.rotatePartGizmo([0, 0, 1], HALF_PI)
    expect(requestSolve).toHaveBeenCalledTimes(1)  // live solve on the turn
    const manipulation = useAssemblyStore.getState().manipulation!
    useAssemblyStore.getState().setDragSolvedPose(
      triadTargetPose(manipulation),
    )
    useAssemblyStore.getState().endPartManipulation()

    const q = findInstance(host.doc, 'p1')!.transform
    const x = rotateVector([q.qx, q.qy, q.qz, q.qw], [1, 0, 0])
    expect(x[0]).toBeCloseTo(0, 9)
    expect(x[1]).toBeCloseTo(1, 9)
    expect(requestSolve).toHaveBeenCalledTimes(2)  // plus the commit solve
  })

  // The triad analogue of the body-grab drop-fidelity test: the grabbed part is
  // solved through a target-pose objective, so the pose the hook folds back in
  // (setDragSolvedPose) is the one the commit must write -- not the raw gizmo
  // delta. Before the fold, a triad dropped at the constrained solve and the
  // commit wrote the unbounded geometric pose instead.
  it('a triad drag commits the last solved pose, not the raw gizmo delta', () => {
    const { host } = mountHost(docWith(instance('p1')))
    // A prior full solve baked p1 off its doc seed.
    const baked = { ...IDENTITY_TRANSFORM, tx: 10 }
    useAssemblyStore.getState().setSnapshot({
      ...useAssemblyStore.getState(),
      transforms: { p1: baked },
    })
    const s = useAssemblyStore.getState()
    s.beginPartManipulation('p1')
    s.dragPartTranslate([3, 0, 0])  // raw gizmo would commit tx 13
    // The live triad solve returns the constrained pose (tx 12); the hook folds
    // it into the session for both drag paths.
    const dropped = { ...IDENTITY_TRANSFORM, tx: 12 }
    useAssemblyStore.getState().setDragSolvedPose(dropped)
    useAssemblyStore.getState().endPartManipulation()

    const committed = findInstance(host.doc, 'p1')!.transform
    expect(Math.abs(committed.tx - dropped.tx)).toBeLessThanOrEqual(1e-4)
    expect(Math.abs(committed.ty - dropped.ty)).toBeLessThanOrEqual(1e-4)
    expect(Math.abs(committed.tz - dropped.tz)).toBeLessThanOrEqual(1e-4)
  })

  it('a fixed instance is not manipulable by drag or gizmo', () => {
    const { host, requestSolve } = mountHost(docWith(instance('p1', { fixed: true })))
    const s = useAssemblyStore.getState()

    expect(s.beginPartManipulation('p1')).toBe(false)
    expect(useAssemblyStore.getState().manipulation).toBeNull()

    // The deltas a viewport would still emit land nowhere.
    s.dragPartTranslate([9, 9, 9])
    s.rotatePartGizmo([0, 0, 1], HALF_PI)
    useAssemblyStore.getState().endPartManipulation()

    expect(findInstance(host.doc, 'p1')!.transform).toEqual(IDENTITY_TRANSFORM)
    expect(requestSolve).not.toHaveBeenCalled()
  })

  it('a click that never moves the part neither dirties the doc nor re-solves', () => {
    const initial = docWith(instance('p1'))
    const { host, requestSolve } = mountHost(initial)
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.dragPartTranslate([0, 0, 0])  // a zero-delta click owes no live solve
    useAssemblyStore.getState().endPartManipulation()

    expect(host.doc).toBe(initial)
    expect(requestSolve).not.toHaveBeenCalled()
  })

  // The gizmo-drag undo step: the commit hands the page one pre-drag doc with a
  // descriptive label, so a store-level drag feeds the page's undo funnel just
  // like any other mutation (assemblyManipulation keeps pointer drags here).
  it('a committed drag pushes one undo step holding the pre-drag doc', () => {
    const initial = docWith(instance('p1'), instance('p2'))
    const { host, pushes } = mountHost(initial)
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.dragPartTranslate([3, 4, 0])
    const manipulation = useAssemblyStore.getState().manipulation!
    useAssemblyStore.getState().setDragSolvedPose(
      triadTargetPose(manipulation),
    )
    useAssemblyStore.getState().endPartManipulation()

    expect(pushes).toHaveLength(1)
    expect(pushes[0].label).toBe('Move part')
    expect(pushes[0].doc).toBe(initial)  // the pre-drag doc, by reference
    expect(findInstance(host.doc, 'p1')!.transform).toMatchObject({ tx: 3, ty: 4, tz: 0 })
  })

  it('cancelling a moved manipulation restores via a solve but never touches the doc', () => {
    const initial = docWith(instance('p1'))
    const { host, requestSolve } = mountHost(initial)
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.dragPartTranslate([5, 0, 0])  // one live solve
    const manipulation = useAssemblyStore.getState().manipulation!
    useAssemblyStore.getState().setDragSolvedPose(
      triadTargetPose(manipulation),
    )
    useAssemblyStore.getState().cancelPartManipulation()  // one restore solve
    useAssemblyStore.getState().endPartManipulation()  // session gone: no solve

    expect(host.doc).toBe(initial)
    // Live tick + restore, but the doc was never mutated.
    expect(requestSolve).toHaveBeenCalledTimes(2)
  })

  it('an unknown handle starts no session', () => {
    mountHost(docWith(instance('p1')))
    expect(useAssemblyStore.getState().beginPartManipulation('ghost')).toBe(false)
  })

  it('a live-drag result merges follower poses and leaves omitted parts (the grabbed one) intact', () => {
    mountHost(docWith(instance('p1'), instance('p2')))
    const seed = { ...IDENTITY_TRANSFORM, tx: 9 }
    // p1 is the grabbed part: it is not in the drag result, so its pose holds.
    useAssemblyStore.getState().setSnapshot({
      ...useAssemblyStore.getState(),
      transforms: { p1: seed, p2: { ...IDENTITY_TRANSFORM } },
    })

    useAssemblyStore.getState().setDragSolveResult({
      transforms: { p2: { ...IDENTITY_TRANSFORM, tx: 4 } },  // only the follower moved
      parts: {},
      edgeCurves: {},
      solveStatus: null,
    })

    const { transforms } = useAssemblyStore.getState()
    expect(transforms.p1).toEqual(seed)  // grabbed part untouched
    expect(transforms.p2).toMatchObject({ tx: 4 })  // follower updated
  })

  // Why the viewport's auto-fit has to be abandoned on grab rather than merely
  // deferred (shouldAutoFit): every live tick hands out a fresh `bodies` object,
  // so anything keyed on its identity re-fires throughout the whole gesture.
  it('a live-drag result replaces the bodies record identity even when it adds nothing', () => {
    mountHost(docWith(instance('p1')))
    const before = useAssemblyStore.getState().parts

    useAssemblyStore.getState().setDragSolveResult({
      transforms: {}, parts: {}, edgeCurves: {}, solveStatus: null,
    })

    expect(useAssemblyStore.getState().parts).not.toBe(before)
  })

  it('setSnapshot preserves the in-flight manipulation and the selection', () => {
    mountHost(docWith(instance('p1')))
    const s = useAssemblyStore.getState()
    s.selectPart('p1')
    s.beginPartManipulation('p1')
    s.dragPartTranslate([2, 0, 0])
    const manipulation = useAssemblyStore.getState().manipulation!
    useAssemblyStore.getState().setDragSolvedPose(
      triadTargetPose(manipulation),
    )

    useAssemblyStore.getState().setSnapshot({
      ...useAssemblyStore.getState(),
      instances: [instance('p1')],
    })

    expect(useAssemblyStore.getState().manipulation?.current.tx).toBe(2)
    expect(useAssemblyStore.getState().subject).toEqual({ kind: 'part', handle: 'p1', from: 'tree' })
  })

  // T1: a held part dragged by an arrow, with a held tick landing between the
  // two moves. The pointer request lives in poseObjective, so the second move
  // cannot overwrite the solved current pose and the part stays where it is.
  it('a held triad translation stays on the solved pose after another move', () => {
    mountHost(docWith(instance('p1')))
    const s = useAssemblyStore.getState()
    const held = { ...IDENTITY_TRANSFORM }

    s.beginPartManipulation('p1')
    s.dragPartTranslate([5, 0, 0])
    useAssemblyStore.getState().setDragSolvedPose(held)
    s.dragPartTranslate([6, 0, 0])

    expect(transformsEqual(drawnPose('p1', held), held)).toBe(true)
    expect(useAssemblyStore.getState().manipulation?.poseObjective?.delta.tx).toBeCloseTo(6, 9)
  })

  // T2: the ring path has the same single writer.
  it('a held triad rotation stays on the solved pose after another move', () => {
    mountHost(docWith(instance('p1')))
    const s = useAssemblyStore.getState()
    const held = { ...IDENTITY_TRANSFORM }

    s.beginPartManipulation('p1')
    s.rotatePartGizmo([0, 0, 1], HALF_PI)
    useAssemblyStore.getState().setDragSolvedPose(held)
    s.rotatePartGizmo([0, 0, 1], Math.PI / 4)

    expect(transformsEqual(drawnPose('p1', held), held)).toBe(true)
  })

  // T4: a held part's first move leaves current at the seed and must still ask
  // for a solve; the zero-delta click test below pins the other half of the guard.
  it('the first move of a held part asks for a solve even before a tick lands', () => {
    const { requestSolve } = mountHost(docWith(instance('p1')))
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.dragPartTranslate([5, 0, 0])

    expect(useAssemblyStore.getState().manipulation?.current).toEqual(IDENTITY_TRANSFORM)
    expect(requestSolve).toHaveBeenCalledTimes(1)
  })

  // T5: a held drag commits nothing, even when released after a landed tick
  // returned the seed and one more pointer move is still in flight.
  it('a held triad drag released mid-motion commits no change', () => {
    const initial = docWith(instance('p1'), instance('p2'))
    const { host, requestSolve, pushes } = mountHost(initial)
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.dragPartTranslate([5, 0, 0])
    useAssemblyStore.getState().setDragSolvedPose({ ...IDENTITY_TRANSFORM })
    s.dragPartTranslate([6, 0, 0])
    useAssemblyStore.getState().endPartManipulation()

    expect(host.doc).toBe(initial)
    expect(pushes).toHaveLength(0)
    expect(useAssemblyStore.getState().settlingOffsets).toEqual({})
    expect(requestSolve).toHaveBeenCalledTimes(2)  // two live moves, no commit solve
  })

  // A real held solve lands a few solver-residual steps off the seed (T7's
  // fixed mate returns ~1e-6), so the commit must treat that residual as unmoved
  // rather than dirtying the doc and pushing a phantom undo entry.
  it('a held triad drag whose solve returns a small residual still commits no change', () => {
    const initial = docWith(instance('p1'))
    const { host, requestSolve, pushes } = mountHost(initial)
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.dragPartTranslate([5, 0, 0])
    useAssemblyStore.getState().setDragSolvedPose({ ...IDENTITY_TRANSFORM, tx: 1e-6 })
    useAssemblyStore.getState().endPartManipulation()

    expect(host.doc).toBe(initial)
    expect(pushes).toHaveLength(0)
    expect(useAssemblyStore.getState().settlingOffsets).toEqual({})
    expect(requestSolve).toHaveBeenCalledTimes(1)
  })

  // Dragging a held part back to the seed after a landed tick must re-solve,
  // so the old nonzero current pose is not left behind to commit on release.
  it('dragging an arrow out, landing a tick, dragging back to zero and releasing commits no change', () => {
    const initial = docWith(instance('p1'))
    const { host, requestSolve, pushes } = mountHost(initial)
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.dragPartTranslate([5, 0, 0])
    useAssemblyStore.getState().setDragSolvedPose({ ...IDENTITY_TRANSFORM, tx: 5 })
    s.dragPartTranslate([0, 0, 0])
    expect(requestSolve).toHaveBeenCalledTimes(2)
    const back = triadTargetPose(useAssemblyStore.getState().manipulation!)
    useAssemblyStore.getState().setDragSolvedPose(back)
    useAssemblyStore.getState().endPartManipulation()

    expect(host.doc).toBe(initial)
    expect(pushes).toHaveLength(0)
    expect(useAssemblyStore.getState().settlingOffsets).toEqual({})
    expect(requestSolve).toHaveBeenCalledTimes(2)
  })

  it('dragging a ring out, landing a tick, dragging back to zero and releasing commits no change', () => {
    const initial = docWith(instance('p1'))
    const { host, requestSolve, pushes } = mountHost(initial)
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.rotatePartGizmo([0, 0, 1], HALF_PI)
    const out = triadTargetPose(useAssemblyStore.getState().manipulation!)
    useAssemblyStore.getState().setDragSolvedPose(out)
    s.rotatePartGizmo([0, 0, 1], 0)
    expect(requestSolve).toHaveBeenCalledTimes(2)
    const back = triadTargetPose(useAssemblyStore.getState().manipulation!)
    useAssemblyStore.getState().setDragSolvedPose(back)
    useAssemblyStore.getState().endPartManipulation()

    expect(host.doc).toBe(initial)
    expect(pushes).toHaveLength(0)
    expect(useAssemblyStore.getState().settlingOffsets).toEqual({})
    expect(requestSolve).toHaveBeenCalledTimes(2)
  })

  // T5b: a held drag has nothing to restore on cancel; a free drag whose tick
  // landed moved the followers and owes one restore solve.
  it('cancelling a held drag requests no restore solve', () => {
    const { requestSolve } = mountHost(docWith(instance('p1')))
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.dragPartTranslate([5, 0, 0])
    useAssemblyStore.getState().setDragSolvedPose({ ...IDENTITY_TRANSFORM })
    useAssemblyStore.getState().cancelPartManipulation()

    expect(requestSolve).toHaveBeenCalledTimes(1)  // live move only
  })

  it('cancelling a held drag after a small residual tick requests no restore solve', () => {
    const { requestSolve } = mountHost(docWith(instance('p1')))
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.dragPartTranslate([5, 0, 0])
    useAssemblyStore.getState().setDragSolvedPose({ ...IDENTITY_TRANSFORM, tx: 1e-6 })
    useAssemblyStore.getState().cancelPartManipulation()

    expect(requestSolve).toHaveBeenCalledTimes(1)
  })

  it('cancelling a free drag whose tick landed requests a restore solve', () => {
    const { requestSolve } = mountHost(docWith(instance('p1')))
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.dragPartTranslate([5, 0, 0])
    useAssemblyStore.getState().setDragSolvedPose({ ...IDENTITY_TRANSFORM, tx: 5 })
    useAssemblyStore.getState().cancelPartManipulation()

    expect(requestSolve).toHaveBeenCalledTimes(2)  // live move + restore
  })

  it('cancelling a requested move before its first tick lands still requests a restore solve', () => {
    const { requestSolve } = mountHost(docWith(instance('p1')))
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.dragPartTranslate([5, 0, 0])
    useAssemblyStore.getState().cancelPartManipulation()

    expect(requestSolve).toHaveBeenCalledTimes(2)  // live move + restore for any in-flight tick
  })

  it('cancelling a body grab before its first tick lands requests a restore solve', () => {
    const { requestSolve } = mountHost(docWith(instance('p1')))
    const s = useAssemblyStore.getState()

    expect(s.beginPartDrag('p1', [0, 0, 0])).toBe(true)
    s.setDragTarget([5, 0, 0])
    useAssemblyStore.getState().cancelPartManipulation()

    expect(requestSolve).toHaveBeenCalledTimes(2)  // target move + restore for in-flight tick
  })

  // A pull on a part its mates hold bent them a little: a red mate dot while the
  // button was down, then an undo entry for a part that never moved.
  describe('a part its mates hold', () => {
    const measured = (freeDof?: Record<string, number>) => useAssemblyStore.setState({
      solveStatus: {
        verdict: 'none', residualNorm: 0, rank: 0, dof: 0, iters: 0, mates: {}, parts: {},
        ...(freeDof && { freeDof }),
      },
    })
    const paths = [
      ['body', () => useAssemblyStore.getState().beginPartDrag('p1', [0, 0, 0])],
      ['triad', () => useAssemblyStore.getState().beginPartManipulation('p1')],
    ] as const

    it.each(paths)('starts no drag by its %s', (_path, begin) => {
      const { host, requestSolve } = mountHost(docWith(instance('p1')))
      const before = host.doc
      measured({ p1: 0 })

      expect(begin()).toBe(false)
      expect(useAssemblyStore.getState().manipulation).toBeNull()
      useAssemblyStore.getState().setDragTarget([50, 0, 0])
      useAssemblyStore.getState().dragPartTranslate([50, 0, 0])
      useAssemblyStore.getState().endPartManipulation()

      expect(requestSolve).not.toHaveBeenCalled()
      expect(host.doc).toBe(before)
    })

    it.each(paths)('starts a drag by its %s when it can move or was not measured', (_path, begin) => {
      mountHost(docWith(instance('p1')))
      const movable: (Record<string, number> | undefined)[] = [{ p1: 1 }, { p1: 6 }, { other: 0 }, undefined]
      for (const freeDof of movable) {
        measured(freeDof)
        expect(begin()).toBe(true)
        useAssemblyStore.getState().cancelPartManipulation()
      }
      useAssemblyStore.setState({ solveStatus: null })
      expect(begin()).toBe(true)
    })
  })

  // T6: a free part tracks the solver one tick behind and commits the last
  // solved pose, never the raw requested delta.
  it('a free part follows the solved pose one tick behind and commits the last solve', () => {
    const { host } = mountHost(docWith(instance('p1')))
    const s = useAssemblyStore.getState()

    s.beginPartManipulation('p1')
    s.dragPartTranslate([2, 0, 0])
    expect(drawnPose('p1', IDENTITY_TRANSFORM).tx).toBeCloseTo(0, 9)

    const first = useAssemblyStore.getState().manipulation!
    useAssemblyStore.getState().setDragSolvedPose(
      triadTargetPose(first),
    )
    expect(drawnPose('p1', IDENTITY_TRANSFORM).tx).toBeCloseTo(2, 9)

    s.dragPartTranslate([4, 0, 0])
    expect(drawnPose('p1', IDENTITY_TRANSFORM).tx).toBeCloseTo(2, 9)

    const second = useAssemblyStore.getState().manipulation!
    useAssemblyStore.getState().setDragSolvedPose(
      triadTargetPose(second),
    )
    expect(drawnPose('p1', IDENTITY_TRANSFORM).tx).toBeCloseTo(4, 9)

    useAssemblyStore.getState().endPartManipulation()
    expect(findInstance(host.doc, 'p1')!.transform.tx).toBeCloseTo(4, 9)
  })

  // M3: the pick snapshot stays baked at the pre-drag pose until the post-commit
  // re-solve lands, a solve round trip after the pointer lifts. The settling
  // offset is what stands in for the re-bake, so the drawn pick buffer follows
  // the parts; it retires exactly when the solve re-bakes them.
  describe('settling offset lifecycle', () => {
    const emptySolve = {
      transforms: {}, parts: {}, edgeCurves: {}, entityMateRefs: {},
      localAnchors: {}, pickGeometry: [], solveStatus: null,
    }

    it('retires a committed drag offset only when the re-bake solve lands', () => {
      mountHost(docWith(instance('p1'), instance('p2')))
      const s = useAssemblyStore.getState()
      expect(s.beginPartManipulation('p1')).toBe(true)
      s.dragPartTranslate([2, 0, 0])
      const manipulation = useAssemblyStore.getState().manipulation!
      useAssemblyStore.getState().setDragSolvedPose(
        triadTargetPose(manipulation),
      )
      useAssemblyStore.getState().endPartManipulation()
      expect(useAssemblyStore.getState().settlingOffsets.p1).toBeTruthy()

      useAssemblyStore.getState().setSolveResult(emptySolve)
      expect(useAssemblyStore.getState().settlingOffsets).toEqual({})
    })

    it('a click that never moved the part leaves no settling offset', () => {
      mountHost(docWith(instance('p1')))
      const s = useAssemblyStore.getState()
      s.beginPartManipulation('p1')
      useAssemblyStore.getState().endPartManipulation()  // no drag move
      expect(useAssemblyStore.getState().settlingOffsets).toEqual({})
    })

    it('setSnapshot preserves the settling offset (store-owned)', () => {
      mountHost(docWith(instance('p1')))
      const offset = { ...IDENTITY_TRANSFORM, tx: 4 }
      useAssemblyStore.setState({ settlingOffsets: { p1: offset } })
      useAssemblyStore.getState().setSnapshot({
        ...DEFAULT_ASSEMBLY_EDITOR_DATA, doc: docWith(instance('p1')),
      })
      // The offset survives the snapshot verbatim, not merely as some value.
      expect(useAssemblyStore.getState().settlingOffsets.p1).toEqual(offset)
    })
  })
})
