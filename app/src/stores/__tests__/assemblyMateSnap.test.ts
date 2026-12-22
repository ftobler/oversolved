// The editor's completing pick snaps the parts together: only `flip` and the
// nearest quarter turn are inferred from the pose, the picked part (or the other
// one when the picked part is pinned) moves to the pose the mate's params ask
// for, and both the reference and the pose land in one undo step. No viewport, no
// ID buffer: the anchor table is handed to the store the way the solve publishes
// it.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { AssemblyDoc, PartInstance, Transform3D } from '@/types/cad'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA, setAssemblyCallbacks } from '@/stores/assemblyStore'
import type { AssemblySolveResult } from '@/stores/assemblyStore'
import { assemblyBuiltinEntityKey, assemblyEntityKey, type EntityMateRefs } from '@/utils/anchorCandidates'
import type { AnchorPose } from '@/kernel/partBundle'
import { resolveAnchorGizmos, type AnchorTable } from '@/utils/anchorGizmos'
import { mateRefOverlay } from '@/utils/mateHighlight'
import { drawnPoseTable } from '@/utils/assemblyRender'
import { poseAnchorTable } from '@/kernel/anchorPose'
import { appendMate, appendPartInstance, findInstance, findMate } from '@/utils/assemblyMutations'
import { AssemblySession } from '@/session/assemblySession'
import type { AssemblyMutationWire } from '@/utils/assemblyMutationWire'
import { ASSEMBLY_BUILTIN_ANCHORS, ASSEMBLY_FRONT_ID, ASSEMBLY_HANDLE } from '@/utils/assemblyBuiltins'
import {
  IDENTITY_TRANSFORM, makeTransform, quatFromAxisAngle, quatMultiply, rotateVector,
  transformQuat, transformTranslation, transformsEqual,
} from '@/utils/transform3d'

const DEG = Math.PI / 180

const ENTITY_A = assemblyEntityKey('p1', 0, 'face', 0)
const ENTITY_B = assemblyEntityKey('p2', 0, 'face', 0)

const ENTITY_MATE_REFS: EntityMateRefs = {
  [ENTITY_A]: [{ part: 'p1', anchor: 'a1' }],
  [ENTITY_B]: [{ part: 'p2', anchor: 'b1' }],
}

const FRAME_ENTITY = assemblyBuiltinEntityKey(ASSEMBLY_FRONT_ID)
const FRAME_REF = { part: ASSEMBLY_HANDLE, anchor: ASSEMBLY_FRONT_ID }

const LOCAL_ANCHOR: AnchorPose = {
  kind: 'plane', point: [0, 0, 0], axis: [0, 0, 1], x_axis: [0, 1, 0],
}

/** A part's anchor in world space at `pose`: the editor's anchor table is the
 *  solved pose of a LOCAL anchor, the same rule solveAssembly publishes. */
function posedAnchor(pose: Transform3D, local: AnchorPose = LOCAL_ANCHOR): AnchorPose {
  const q = transformQuat(pose)
  const point = rotateVector(q, local.point as [number, number, number])
  const t = transformTranslation(pose)
  return {
    kind: local.kind,
    point: [point[0] + t[0], point[1] + t[1], point[2] + t[2]],
    axis: rotateVector(q, local.axis),
    ...(local.x_axis !== undefined && { x_axis: rotateVector(q, local.x_axis) }),
  }
}

function instance(handle: string, docId: string, fixed = false, transform: Transform3D = IDENTITY_TRANSFORM): PartInstance {
  return {
    handle,
    doc_id: docId,
    doc_rev: 0,
    transform: { ...transform },
    visible: true,
    ...(fixed && { fixed: true }),
  }
}

function docWith(kind: Parameters<typeof appendMate>[1], parts: PartInstance[] = [instance('p1', 'doc-p1'), instance('p2', 'doc-p2', false, TURNED_POSE)]): AssemblyDoc {
  let doc: AssemblyDoc = { kind: 'assembly', features: [] }
  for (const part of parts) {
    doc = appendPartInstance(doc, part.doc_id, part.doc_rev, {
      handle: part.handle,
      transform: part.transform,
      ...(part.fixed !== undefined && { fixed: part.fixed }),
    })
  }
  return appendMate(doc, kind, 'm1')
}

/** A fixed-quantity equality for hand-computed poses. */
function expectVec(actual: readonly number[] | undefined, expected: readonly number[]): void {
  expect(actual).toBeDefined()
  for (let i = 0; i < 3; i++) expect(actual![i]).toBeCloseTo(expected[i], 9)
}

const { getState } = useAssemblyStore

const requestSolve = vi.fn()

interface Host {
  history: AssemblySession
}

/** Stands in for the AssemblyEditor: the real Rust session, so an undo here
 *  restores exactly what one step wrote. */
function mountHost(initial: AssemblyDoc): Host {
  const history = new AssemblySession()
  const opened = history.open(initial, { cap: 200 })
  if (!opened.ok) throw new Error(opened.message)
  const mutate = (_label: string, mutation: AssemblyMutationWire) => {
    const changed = history.oneShot(mutation)
    if (changed) {
      const doc = history.doc()
      if (doc) getState().setSnapshot({ ...getState(), doc })
    }
    return changed
  }
  setAssemblyCallbacks({ mutateDoc: mutate, mutateDocSession: mutate, requestSolve })
  getState().setSnapshot({ ...DEFAULT_ASSEMBLY_EDITOR_DATA, doc: initial })
  return { history }
}

/** A p2 pose that sits away and is turned about two axes: the plane normal is
 *  30 degrees off +Z and its canonical frame also carries a 20 degree roll. */
const TURNED_POSE = makeTransform(
  [20, 0, 0],
  quatMultiply(quatFromAxisAngle([0, 1, 0], 30 * DEG), quatFromAxisAngle([0, 0, 1], 20 * DEG)),
)

function solveWith(poseOfP2: Transform3D, poseOfP1: Transform3D = IDENTITY_TRANSFORM): AssemblySolveResult {
  // The solve publishes part-frame anchors; the store poses them itself.
  const localAnchors: AnchorTable = {
    p1: { a1: LOCAL_ANCHOR },
    p2: { b1: LOCAL_ANCHOR },
  }
  return {
    transforms: { p1: poseOfP1, p2: poseOfP2 },
    parts: {},
    edgeCurves: {},
    entityMateRefs: ENTITY_MATE_REFS,
    localAnchors,
    pickGeometry: [],
    solveStatus: null,
  }
}

/** The solved scene with one free part and the assembly's own front plane as the
 *  other reference. The frame's pose is the identity and it has no instance, so
 *  it can never be the part the snap moves. */
function frameSolve(handle: string, anchor: string, pose: Transform3D): AssemblySolveResult {
  return {
    transforms: { [handle]: pose },
    parts: {},
    edgeCurves: {},
    entityMateRefs: {
      [FRAME_ENTITY]: [FRAME_REF],
      [handle === 'p1' ? ENTITY_A : ENTITY_B]: [{ part: handle, anchor }],
    },
    localAnchors: {
      [ASSEMBLY_HANDLE]: ASSEMBLY_BUILTIN_ANCHORS,
      [handle]: { [anchor]: LOCAL_ANCHOR },
    },
    pickGeometry: [],
    solveStatus: null,
  }
}

/** Fill A, then B: the second pick completes the pair. */
function pickPair(): void {
  getState().setActiveMateField({ featureId: 'm1', field: 'ref_a' })
  getState().pickFromHitsOrCycle([{ entityKey: ENTITY_A }])
  getState().setActiveMateField({ featureId: 'm1', field: 'ref_b' })
  getState().pickFromHitsOrCycle([{ entityKey: ENTITY_B }])
}

function mate() {
  return findMate(getState().doc!, 'm1')!
}

function poseOf(handle: string): Transform3D {
  return findInstance(getState().doc!, handle)!.transform
}

beforeEach(() => {
  vi.clearAllMocks()
  getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  getState().setActiveMateField(null)
  getState().selectMate(null)
  getState().clearPickCandidates()
  setAssemblyCallbacks(null)
})

describe('a completing pick snaps one part', () => {
  it('moves the picked part and leaves the other where it is', () => {
    mountHost(docWith('fixed'))
    getState().setSolveResult(solveWith(TURNED_POSE))
    pickPair()

    const written = mate()
    expect(written.ref_a.part).toBe('p1')
    expect(written.ref_b.part).toBe('p2')
    // The on-screen angle and gap are NOT authored: 20 degrees is nearest to 0,
    // which is stored as absent.
    expect('angle' in written).toBe(false)
    expect('offset' in written).toBe(false)
    expect('flip' in written).toBe(false)

    // Part 1 did not move; part 2's anchor landed on part 1's, facing the same
    // way as before (the axes were already on the same side), at zero roll.
    expect(transformsEqual(poseOf('p1'), IDENTITY_TRANSFORM)).toBe(true)
    const moved = posedAnchor(poseOf('p2'))
    expectVec(moved.point, [0, 0, 0])
    expectVec(moved.axis, [0, 0, 1])
    expectVec(moved.x_axis, [0, 1, 0])
    // The part is drawn at the snapped pose before the deferred solve lands.
    expect(transformsEqual(getState().settledPose('p2')!, poseOf('p2'))).toBe(true)
  })

  it('puts the completing reference and its pose in one undo step', () => {
    const { history } = mountHost(docWith('fixed'))
    getState().setSolveResult(solveWith(TURNED_POSE))
    pickPair()
    // No editor session is open in this harness, so each pick is its own step;
    // the completing pick is the last one and carries the snap.
    expect(history.undoLength()).toBe(2)

    expect(history.undo()).toBe(true)
    const restored = history.doc()!
    expect(findMate(restored, 'm1')!.ref_b).toEqual({ part: '', anchor: '' })
    expect(findMate(restored, 'm1')!.ref_a.part).toBe('p1')
    expect(findInstance(restored, 'p2')!.transform).toEqual(TURNED_POSE)
  })

  it('rolls the part to the nearest quarter, and one undo takes angle and pose back', () => {
    const turned = makeTransform([20, 0, 0], quatFromAxisAngle([0, 0, 1], 100 * DEG))
    const { history } = mountHost(docWith('fixed', [instance('p1', 'doc-p1'), instance('p2', 'doc-p2', false, turned)]))
    getState().setSolveResult(solveWith(turned))
    pickPair()

    expect(mate().angle).toBe(90)
    expect('offset' in mate()).toBe(false)
    expect(transformsEqual(poseOf('p2'), makeTransform([0, 0, 0], quatFromAxisAngle([0, 0, 1], 90 * DEG)))).toBe(true)

    expect(history.undo()).toBe(true)
    expect('angle' in findMate(history.doc()!, 'm1')!).toBe(false)
    expect(findInstance(history.doc()!, 'p2')!.transform).toEqual(turned)
  })

  it('keeps flip from the pose so the snap is the smaller motion', () => {
    // p2's axis is anti-parallel (+20 mm away): the pair already faces opposite,
    // so the snapped axis must stay anti-parallel, not swing a half turn.
    const flipped = makeTransform([20, 0, 0], quatFromAxisAngle([0, 1, 0], 180 * DEG))
    mountHost(docWith('fixed'))
    getState().setSolveResult(solveWith(flipped))
    pickPair()

    expect(mate().flip).toBe(true)
    expectVec(posedAnchor(poseOf('p2')).axis, [0, 0, -1])
    expectVec(posedAnchor(poseOf('p2')).point, [0, 0, 0])
  })

  it('moves the other part when the picked one is fixed', () => {
    mountHost(docWith('fixed', [instance('p1', 'doc-p1'), instance('p2', 'doc-p2', true, TURNED_POSE)]))
    getState().setSolveResult(solveWith(TURNED_POSE))
    pickPair()

    // p2 is pinned: its authored pose and its anchor stay exactly as solved.
    expect(poseOf('p2')).toEqual(TURNED_POSE)
    // p1's anchor lands on p2's, and its axis follows p2's side (flip false).
    const bAnchor = posedAnchor(TURNED_POSE)
    const movedA = posedAnchor(poseOf('p1'))
    expectVec(movedA.point, bAnchor.point)
    expectVec(movedA.axis, bAnchor.axis)
    expect(transformsEqual(poseOf('p1'), IDENTITY_TRANSFORM)).toBe(false)
  })

  it('does not snap at all when both parts are fixed', () => {
    mountHost(docWith('fixed', [
      instance('p1', 'doc-p1', true),
      instance('p2', 'doc-p2', true, TURNED_POSE),
    ]))
    getState().setSolveResult(solveWith(TURNED_POSE))
    pickPair()

    expect(poseOf('p1')).toEqual(IDENTITY_TRANSFORM)
    expect(poseOf('p2')).toEqual(TURNED_POSE)
    // The refs still land. The verdict is the solver's, not this mocked store's:
    // `grounded_body_never_moves` (mate_residuals/tests/manifold.rs) pins that a
    // contradiction between grounded bodies reads Overconstrained.
    expect(mate().ref_b.part).toBe('p2')
  })
})

describe('picking against the assembly frame', () => {
  it('moves the free part when the frame is ref_a', () => {
    mountHost(docWith('fixed'))
    getState().setSolveResult(frameSolve('p2', 'b1', TURNED_POSE))
    getState().setActiveMateField({ featureId: 'm1', field: 'ref_a' })
    getState().pickFromHitsOrCycle([{ entityKey: FRAME_ENTITY }])
    getState().setActiveMateField({ featureId: 'm1', field: 'ref_b' })
    getState().pickFromHitsOrCycle([{ entityKey: ENTITY_B }])

    expect(mate().ref_a).toEqual(FRAME_REF)
    expect(mate().ref_b.part).toBe('p2')
    // The frame has no instance and cannot move, so B takes the snap as mover b.
    expect(transformsEqual(poseOf('p1'), IDENTITY_TRANSFORM)).toBe(true)
    const moved = posedAnchor(poseOf('p2'))
    expectVec(moved.point, [0, 0, 0])
    expectVec(moved.axis, [0, 0, 1])
  })

  it('moves the free part as mover a when the frame is ref_b', () => {
    mountHost(docWith('fixed', [instance('p1', 'doc-p1', false, TURNED_POSE), instance('p2', 'doc-p2')]))
    getState().setSolveResult(frameSolve('p1', 'a1', TURNED_POSE))
    getState().setActiveMateField({ featureId: 'm1', field: 'ref_a' })
    getState().pickFromHitsOrCycle([{ entityKey: ENTITY_A }])
    getState().setActiveMateField({ featureId: 'm1', field: 'ref_b' })
    getState().pickFromHitsOrCycle([{ entityKey: FRAME_ENTITY }])

    expect(mate().ref_a.part).toBe('p1')
    expect(mate().ref_b).toEqual(FRAME_REF)
    // The completing pick names the frame, which cannot move, so the free part
    // takes the snap as side A.
    const moved = posedAnchor(poseOf('p1'))
    expectVec(moved.point, [0, 0, 0])
    expectVec(moved.axis, [0, 0, 1])
    expect(transformsEqual(poseOf('p1'), TURNED_POSE)).toBe(false)
  })
})

describe('a re-pick snaps to the params the mate holds', () => {
  it('keeps a typed offset and snaps to it on a re-pick', () => {
    const { history } = mountHost(docWith('fixed'))
    getState().setSolveResult(solveWith(TURNED_POSE))
    pickPair()
    // The editor types 5 into the offset box (the solve is deferred by the
    // armed field), then the user re-picks B. The parameter edit is a real
    // mutation, so the engine's live doc carries it into the next step.
    expect(history.oneShot({ type: 'update_mate', id: 'm1', patch: { offset: 5 } })).toBe(true)
    getState().setSnapshot({ ...getState(), doc: history.doc()! })
    getState().setActiveMateField({ featureId: 'm1', field: 'ref_b' })
    getState().pickFromHitsOrCycle([{ entityKey: ENTITY_B }])

    expect(mate().offset).toBe(5)
    // A is at the origin with +Z up, so the scalar 5 is five millimetres along
    // +Z: B's anchor lands there, not on A's anchor.
    expectVec(posedAnchor(poseOf('p2')).point, [0, 0, 5])
  })

  it('leaves a sliding mate without an authored angle', () => {
    mountHost(docWith('sliding'))
    getState().setSolveResult(solveWith(TURNED_POSE))
    pickPair()

    expect('angle' in mate()).toBe(false)
    // Prismatic: only the perpendicular gap closes; the anchors share the axis
    // line through A. The 20 mm was purely across the axis, so it all closes.
    const moved = posedAnchor(poseOf('p2'))
    expectVec([moved.point[0], moved.point[1], 0], [0, 0, 0])
    expectVec(moved.axis, [0, 0, 1])
  })

  it('leaves a rotating hinge free: only the axis and point align', () => {
    // Already axis-aligned but rolled 30 degrees: a rotating mate reads no
    // absolute roll, so the snap must not spin it.
    const rolled = makeTransform([20, 0, 0], quatFromAxisAngle([0, 0, 1], 30 * DEG))
    mountHost(docWith('rotating'))
    getState().setSolveResult(solveWith(rolled))
    pickPair()

    const moved = poseOf('p2')
    expect(transformsEqual(moved, makeTransform([0, 0, 0], quatFromAxisAngle([0, 0, 1], 30 * DEG)))).toBe(true)
    expectVec(posedAnchor(moved).x_axis, [-Math.sin(30 * DEG), Math.cos(30 * DEG), 0])
  })
})

// bug-anchor-orbs-stale-pose: the snap writes a settling offset and defers its
// solve, and every anchor read (the drawn balls, the hover gizmos, the committed
// orbs, the next pick's snap) must follow that settled pose, not the last solve.
describe('anchors follow the settled pose while the solve is deferred', () => {
  it('poses the snapped part\'s anchors where the part is drawn', () => {
    mountHost(docWith('fixed'))
    getState().setSolveResult(solveWith(TURNED_POSE))
    pickPair()
    // The solve is owed, not run: p2 is still baked at TURNED_POSE and drawn at
    // the snap through its settling offset.
    expect(getState().mateFieldDirty).toBe(true)
    expect(transformsEqual(getState().transforms.p2, TURNED_POSE)).toBe(true)
    const drawn = getState().settledPose('p2')!
    const expected = posedAnchor(drawn)
    const anchor = getState().drawnAnchors().p2.b1
    expectVec(anchor.point, expected.point)
    expectVec(anchor.axis, expected.axis)
    expectVec(anchor.x_axis, expected.x_axis!)
    // Before the fix the table still said where the part used to be.
    expect(anchor.point[0]).not.toBeCloseTo(posedAnchor(TURNED_POSE).point[0], 3)
  })

  it('puts the hover gizmos and the committed ref orbs on the drawn part', () => {
    mountHost(docWith('fixed'))
    getState().setSolveResult(solveWith(TURNED_POSE))
    pickPair()
    const expected = posedAnchor(getState().settledPose('p2')!).point
    const table = getState().drawnAnchors()
    const hover = resolveAnchorGizmos([{ entityKey: ENTITY_B }], ENTITY_MATE_REFS, table)
    expect(hover.map(g => g.key)).toEqual(['p2|b1'])
    expectVec(hover[0].point, expected)
    const committed = mateRefOverlay(mate(), ENTITY_MATE_REFS, table).gizmos
    expectVec(committed.find(g => g.key === 'p2|b1')?.point, expected)
  })

  // Trap: the snap pairs each anchor with its part's pose. Drawn anchors against
  // the baked part pose would build the re-pick's pose from the pre-snap pose
  // plus a gap measured at the snapped one, and throw the part off.
  it('re-picking A while the snap still settles does not move the part again', () => {
    mountHost(docWith('fixed'))
    getState().setSolveResult(solveWith(TURNED_POSE))
    pickPair()
    const snapped = poseOf('p2')
    getState().setActiveMateField({ featureId: 'm1', field: 'ref_a' })
    getState().pickFromHitsOrCycle([{ entityKey: ENTITY_A }])
    expect(transformsEqual(poseOf('p2'), snapped)).toBe(true)
    expect(transformsEqual(getState().settledPose('p2')!, snapped)).toBe(true)
  })

  it('a re-pick against a turned A lands B on A from the settled poses', () => {
    // A is turned and away, so a pose built from the baked B pose plus a gap
    // measured at the drawn one cannot land on A's anchor by accident.
    const turnedA = makeTransform([0, 7, 0], quatFromAxisAngle([1, 0, 0], 40 * DEG))
    const { history } = mountHost(docWith('fixed', [instance('p1', 'doc-p1', false, turnedA), instance('p2', 'doc-p2', false, TURNED_POSE)]))
    getState().setSolveResult(solveWith(TURNED_POSE, turnedA))
    pickPair()
    // The editor types an offset while the solve is still owed.
    expect(history.oneShot({ type: 'update_mate', id: 'm1', patch: { offset: 5 } })).toBe(true)
    getState().setSnapshot({ ...getState(), doc: history.doc()! })
    getState().setActiveMateField({ featureId: 'm1', field: 'ref_b' })
    getState().pickFromHitsOrCycle([{ entityKey: ENTITY_B }])
    // Offset 5 along A's own +Z from A's anchor.
    const a = posedAnchor(turnedA)
    const target = a.point.map((c, i) => c + 5 * a.axis[i])
    expectVec(posedAnchor(poseOf('p2')).point, target)
    expectVec(posedAnchor(getState().settledPose('p2')!).point, target)
  })
})

describe('anchors follow a drag', () => {
  it('follows a follower a live tick re-posed', () => {
    mountHost(docWith('fixed'))
    getState().setSolveResult(solveWith(TURNED_POSE))
    const ticked = makeTransform([3, 4, 5], quatFromAxisAngle([0, 0, 1], 10 * DEG))
    getState().setDragSolveResult({
      transforms: { p2: ticked }, parts: {}, edgeCurves: {}, shapeFacts: {}, threadFaces: {}, solveStatus: null,
    })
    expectVec(getState().drawnAnchors().p2.b1.point, posedAnchor(ticked).point)
  })

  it('follows the grabbed part live and after the committed drag settles', () => {
    mountHost(docWith('fixed'))
    getState().setSolveResult(solveWith(TURNED_POSE))
    expect(getState().beginPartManipulation('p1')).toBe(true)
    getState().dragPartTranslate([0, 6, 0])
    // The live tick lands the grabbed part where the pointer asked.
    getState().setDragSolvedPose(makeTransform([0, 6, 0], [0, 0, 0, 1]))
    const { transforms, manipulation, settlingOffsets, localAnchors } = getState()
    const drawn = drawnPoseTable(transforms, manipulation, settlingOffsets)
    // The viewport's memo: the drawn table the meshes ride.
    expectVec(poseAnchorTable(localAnchors, drawn).p1.a1.point, posedAnchor(drawn.p1).point)
    expectVec(drawn.p1 && [drawn.p1.tx, drawn.p1.ty, drawn.p1.tz], [0, 6, 0])

    getState().endPartManipulation()
    // Committed and owed: the baked pose is the old one, the settled one moved.
    expect(transformsEqual(getState().transforms.p1, IDENTITY_TRANSFORM)).toBe(true)
    expectVec(getState().drawnAnchors().p1.a1.point, [0, 6, 0])
  })
})
