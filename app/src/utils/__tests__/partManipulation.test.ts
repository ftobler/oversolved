import { describe, it, expect } from 'vitest'
import type { AssemblyDoc, PartInstance } from '@/types/cad'
import {
  beginPartManipulation,
  beginManipulation,
  commitManipulation,
  dragTranslate,
  drawnPose,
  gizmoRotate,
  isManipulable,
  livePartPose,
  poseOffsetFor,
  setDragSolvedPose,
  settledTransforms,
  showsTriad,
  triadPoseDrag,
  triadTargetPose,
} from '@/utils/partManipulation'
import { findInstance } from '@/utils/assemblyMutations'
import { IDENTITY_TRANSFORM, quatFromAxisAngle, makeTransform, rotateVector } from '@/utils/transform3d'

const HALF_PI = Math.PI / 2

function docWith(...instances: PartInstance[]): AssemblyDoc {
  return {
    kind: 'assembly',
    features: instances.map((instance, i) => ({
      id: `feat-${i}`,
      kind: 'part_instance' as const,
      instance,
    })),
  }
}

function instance(handle: string, extra: Partial<PartInstance> = {}): PartInstance {
  return {
    handle,
    doc_id: `doc-${handle}`,
    doc_rev: 1,
    transform: { ...IDENTITY_TRANSFORM },
    ...extra,
  }
}

describe('isManipulable', () => {
  it('rejects a fixed instance and a missing one', () => {
    expect(isManipulable(instance('p1'))).toBe(true)
    expect(isManipulable(instance('p1', { fixed: true }))).toBe(false)
    expect(isManipulable(undefined)).toBe(false)
  })
})

describe('showsTriad', () => {
  it('hides the triad on a part the solve measured as fully held', () => {
    expect(showsTriad(instance('p1'), 0)).toBe(false)
  })

  it('shows it on a part that can still move, and when nothing was measured', () => {
    expect(showsTriad(instance('p1'), 1)).toBe(true)
    expect(showsTriad(instance('p1'), 6)).toBe(true)
    expect(showsTriad(instance('p1'), undefined)).toBe(true)
  })

  it('never shows it on a fixed or missing part, whatever the freedom', () => {
    expect(showsTriad(instance('p1', { fixed: true }), undefined)).toBe(false)
    expect(showsTriad(undefined, 3)).toBe(false)
  })
})

describe('beginManipulation', () => {
  it('seeds the session from the instance transform with an identity pose objective', () => {
    const doc = docWith(instance('p1', { transform: { ...IDENTITY_TRANSFORM, tx: 4 } }))
    const session = beginManipulation(doc, 'p1')!
    expect(session.handle).toBe('p1')
    expect(session.seed.tx).toBe(4)
    expect(session.current).toEqual(session.seed)
    expect(session.base).toEqual(session.seed)
    expect(session.poseObjective).toEqual({
      handle: 'p1', delta: IDENTITY_TRANSFORM, kind: 'slide', pivot: [4, 0, 0],
    })
  })

  it('returns null for a fixed instance and for an unknown handle', () => {
    const doc = docWith(instance('p1', { fixed: true }))
    expect(beginManipulation(doc, 'p1')).toBeNull()
    expect(beginManipulation(doc, 'nope')).toBeNull()
  })
})

describe('drag translate', () => {
  it('measures the requested delta from the seed without moving current', () => {
    const doc = docWith(instance('p1', { transform: { ...IDENTITY_TRANSFORM, tx: 1 } }))
    let session = beginManipulation(doc, 'p1')!
    session = dragTranslate(session, [2, 0, 0])
    session = dragTranslate(session, [2, 0, 0])  // same pointer position, resent
    expect(session.poseObjective!.delta.tx).toBeCloseTo(2, 9)
    expect(session.current.tx).toBe(1)  // only the solver writes current
    expect(session.seed.tx).toBe(1)
  })

  it('drag-end writes the last solved pose onto the instance', () => {
    const doc = docWith(instance('p1'), instance('p2'))
    let session = dragTranslate(beginManipulation(doc, 'p1')!, [1, 2, 3])
    session = setDragSolvedPose(session, triadTargetPose(session), session.seed)
    const { doc: next, changed } = commitManipulation(doc, session)

    expect(changed).toBe(true)
    expect(findInstance(next, 'p1')!.transform).toMatchObject({ tx: 1, ty: 2, tz: 3 })
    // Untouched parts and the input doc are left alone (pure mutation).
    expect(findInstance(next, 'p2')!.transform).toEqual(IDENTITY_TRANSFORM)
    expect(findInstance(doc, 'p1')!.transform).toEqual(IDENTITY_TRANSFORM)
  })

  it('a drag whose solve has not landed commits nothing', () => {
    const doc = docWith(instance('p1'))
    const session = dragTranslate(beginManipulation(doc, 'p1')!, [3, 0, 0])
    const { doc: next, changed } = commitManipulation(doc, session)
    expect(changed).toBe(false)
    expect(next).toBe(doc)
  })

  it('a drag that never left the seed pose commits nothing', () => {
    const doc = docWith(instance('p1'))
    const session = dragTranslate(beginManipulation(doc, 'p1')!, [0, 0, 0])
    const { doc: next, changed } = commitManipulation(doc, session)
    expect(changed).toBe(false)
    expect(next).toBe(doc)
  })
})

describe('gizmo rotate', () => {
  it('composes with the existing quaternion instead of replacing it', () => {
    const seed = makeTransform([0, 0, 0], quatFromAxisAngle([0, 0, 1], HALF_PI))
    const doc = docWith(instance('p1', { transform: seed }))
    let session = gizmoRotate(beginManipulation(doc, 'p1')!, [0, 0, 1], HALF_PI)
    session = setDragSolvedPose(session, triadTargetPose(session), session.seed)
    const t = commitManipulation(doc, session).doc
    const q = findInstance(t, 'p1')!.transform
    // 90 + 90 about Z: the part's local +X ends at world -X.
    const x = rotateVector([q.qx, q.qy, q.qz, q.qw], [1, 0, 0])
    expect(x[0]).toBeCloseTo(-1, 9)
    expect(x[1]).toBeCloseTo(0, 9)
  })

  it('spins about the part origin when no pivot is given, keeping the translation put', () => {
    const doc = docWith(instance('p1', { transform: { ...IDENTITY_TRANSFORM, tx: 7 } }))
    const session = gizmoRotate(beginManipulation(doc, 'p1')!, [0, 0, 1], HALF_PI)
    const target = triadTargetPose(session)
    expect(target.tx).toBeCloseTo(7, 9)
    expect(target.ty).toBeCloseTo(0, 9)
    expect(session.current).toEqual(session.seed)  // current waits for the solve
  })

  it('orbits the part when an external pivot is given', () => {
    const doc = docWith(instance('p1', { transform: { ...IDENTITY_TRANSFORM, tx: 1 } }))
    const session = gizmoRotate(beginManipulation(doc, 'p1')!, [0, 0, 1], HALF_PI, [0, 0, 0])
    const target = triadTargetPose(session)
    expect(target.tx).toBeCloseTo(0, 9)
    expect(target.ty).toBeCloseTo(1, 9)
  })

  it('measures the angle from pointer-down, so a resent frame does not double-rotate', () => {
    const doc = docWith(instance('p1'))
    let session = beginManipulation(doc, 'p1')!
    session = gizmoRotate(session, [0, 0, 1], HALF_PI)
    session = gizmoRotate(session, [0, 0, 1], HALF_PI)
    const target = triadTargetPose(session)
    const x = rotateVector([target.qx, target.qy, target.qz, target.qw], [1, 0, 0])
    expect(x[1]).toBeCloseTo(1, 9)  // +Y, i.e. a single 90-degree turn
  })
})

describe('triadTargetPose', () => {
  it('composes the requested delta over the drawn pose, not the doc seed', () => {
    const doc = docWith(instance('p1'))
    const solved = { ...IDENTITY_TRANSFORM, tx: 10 }
    let session = dragTranslate(beginManipulation(doc, 'p1', solved)!, [3, 0, 0])
    expect(triadTargetPose(session).tx).toBeCloseTo(13, 9)
    expect(triadTargetPose(dragTranslate(beginManipulation(doc, 'p1')!, [3, 0, 0])).tx).toBeCloseTo(3, 9)
    session = setDragSolvedPose(session, solved, { ...IDENTITY_TRANSFORM })
    expect(session.current.tx).toBeCloseTo(10, 9)
    // The solved pose folded into current does not change the request.
    expect(session.poseObjective!.delta.tx).toBeCloseTo(3, 9)
  })
})

describe('triadPoseDrag', () => {
  const settled = { p1: { ...IDENTITY_TRANSFORM, tx: 10 }, p2: { ...IDENTITY_TRANSFORM, ty: 4 } }

  it('asks for the drawn pose turned about the pivot, given in the part frame', () => {
    const doc = docWith(instance('p1'), instance('p2'))
    const turned = gizmoRotate(beginManipulation(doc, 'p1', settled.p1)!, [0, 0, 1], HALF_PI, [12, 0, 0])
    const drag = triadPoseDrag(turned, settled)!
    expect(drag).toMatchObject({ handle: 'p1', kind: 'turn', pivot: [2, 0, 0] })
    // The pivot is the one point the turn leaves alone.
    const { target } = drag
    const p = rotateVector([target.qx, target.qy, target.qz, target.qw], drag.pivot)
    expect(p[0] + target.tx).toBeCloseTo(12, 9)
    expect(p[1] + target.ty).toBeCloseTo(0, 9)
    expect(drag.current).toEqual(settled)
  })

  it('starts the grabbed part at its live solved pose and the rest at their settled ones', () => {
    const doc = docWith(instance('p1'), instance('p2'))
    const dragged = dragTranslate(beginManipulation(doc, 'p1', settled.p1)!, [3, 0, 0], [12, 0, 0])
    const landed = setDragSolvedPose(dragged, { ...IDENTITY_TRANSFORM, tx: 11 }, settled.p1)
    const drag = triadPoseDrag(landed, settled)!
    expect(drag).toMatchObject({ kind: 'slide', pivot: [2, 0, 0] })
    expect(drag.target.tx).toBeCloseTo(13, 9)
    expect(drag.current.p1.tx).toBeCloseTo(11, 9)
    expect(drag.current.p2).toEqual(settled.p2)
  })

  // A full solve can land mid-gesture and re-bake the part. The request was
  // authored against the pose on screen at pointer-down and must not be
  // composed onto the new one, or the part jumps by the difference.
  it('keeps its target when a solve re-settles the part mid-drag', () => {
    const doc = docWith(instance('p1'), instance('p2'))
    const dragged = gizmoRotate(beginManipulation(doc, 'p1', settled.p1)!, [0, 0, 1], HALF_PI, [12, 0, 0])
    const before = triadPoseDrag(dragged, settled)!
    const after = triadPoseDrag(dragged, { ...settled, p1: { ...settled.p1, tx: 250 } })!
    expect(after.target).toEqual(before.target)
    expect(after.pivot).toEqual(before.pivot)
  })
})

describe('livePartPose', () => {
  it('carries the solved drag delta onto the baked pose, not onto the doc seed', () => {
    const doc = docWith(instance('p1'))
    // A mate solved p1 to tx 10 while its doc seed stayed at the origin.
    const solved = { ...IDENTITY_TRANSFORM, tx: 10 }
    const dragged = dragTranslate(beginManipulation(doc, 'p1')!, [3, 0, 0])
    const session = setDragSolvedPose(dragged, { ...IDENTITY_TRANSFORM, tx: 13 }, solved)

    expect(livePartPose(session, solved).tx).toBeCloseTo(13, 9)
    expect(session.current.tx).toBeCloseTo(3, 9)  // delta over the seed, carried over the baked pose
  })

  it('translates a mate-rotated part without disturbing its solved orientation', () => {
    const doc = docWith(instance('p1'))
    const solved = makeTransform([0, 0, 0], quatFromAxisAngle([0, 0, 1], HALF_PI))
    const dragged = dragTranslate(beginManipulation(doc, 'p1', solved)!, [0, 5, 0])
    const target = triadTargetPose(dragged)
    const session = setDragSolvedPose(dragged, target, solved)
    const pose = livePartPose(session, solved)

    expect(pose.ty).toBeCloseTo(5, 9)
    const x = rotateVector([pose.qx, pose.qy, pose.qz, pose.qw], [1, 0, 0])
    expect(x[1]).toBeCloseTo(1, 9)  // still the solved 90-degree turn, no extra spin
  })

  it('falls back to the seed for a part no solve has posed yet', () => {
    const doc = docWith(instance('p1', { transform: { ...IDENTITY_TRANSFORM, tx: 2 } }))
    const dragged = dragTranslate(beginManipulation(doc, 'p1')!, [1, 0, 0])
    const target = triadTargetPose(dragged)
    const session = setDragSolvedPose(dragged, target, { ...IDENTITY_TRANSFORM, tx: 2 })
    expect(livePartPose(session, undefined)).toMatchObject({ tx: 3 })
  })

  it('commits the live pose, so releasing a mate-pulled part does not teleport it back', () => {
    const doc = docWith(instance('p1'))
    const solved = { ...IDENTITY_TRANSFORM, tx: 10 }
    const dragged = dragTranslate(beginManipulation(doc, 'p1')!, [3, 0, 0])
    const session = setDragSolvedPose(dragged, { ...IDENTITY_TRANSFORM, tx: 13 }, solved)
    const { doc: next, changed } = commitManipulation(doc, session, solved)

    expect(changed).toBe(true)
    expect(findInstance(next, 'p1')!.transform).toMatchObject({ tx: 13 })
  })
})

describe('fixed instances are not manipulable by either path', () => {
  it('a part fixed mid-drag keeps its transform on commit', () => {
    const doc = docWith(instance('p1'))
    const dragged = dragTranslate(beginManipulation(doc, 'p1')!, [5, 5, 5])
    const spun = gizmoRotate(dragged, [0, 0, 1], HALF_PI)

    // The user fixes the part before releasing the pointer, after a solve has
    // already moved the drawn pose off the seed.
    const pinned = docWith(instance('p1', { fixed: true }))
    for (const session of [dragged, spun]) {
      const landed = setDragSolvedPose(
        session,
        triadTargetPose(session),
        session.seed,
      )
      const { doc: next, changed } = commitManipulation(pinned, landed)
      expect(changed).toBe(false)
      expect(next).toBe(pinned)
      expect(findInstance(next, 'p1')!.transform).toEqual(IDENTITY_TRANSFORM)
    }
  })
})

describe('settledTransforms', () => {
  it('returns a copy of transforms when settling is empty', () => {
    const transforms = {
      a: { ...IDENTITY_TRANSFORM, tx: 1 },
      b: { ...IDENTITY_TRANSFORM, tx: 2 },
    }
    const result = settledTransforms(transforms, {})
    expect(result).toEqual(transforms)
    expect(result).not.toBe(transforms)
    expect(transforms.a.tx).toBe(1)  // input not mutated
  })

  it('composes settling offset onto the base transform', () => {
    const base = { ...IDENTITY_TRANSFORM, tx: 10 }
    const offset = { ...IDENTITY_TRANSFORM, tx: 5 }
    const result = settledTransforms({ p1: base }, { p1: offset })
    expect(result.p1.tx).toBeCloseTo(15, 9)
    expect(result.p1.qw).toBeCloseTo(1, 9)
  })

  it('falls back to IDENTITY_TRANSFORM for handles only in settling', () => {
    const offset = { ...IDENTITY_TRANSFORM, tx: 3, ty: 4 }
    const result = settledTransforms({}, { lone: offset })
    expect(result.lone.tx).toBeCloseTo(3, 9)
    expect(result.lone.ty).toBeCloseTo(4, 9)
    expect(result.lone.qw).toBeCloseTo(1, 9)
  })

  it('does not mutate input objects', () => {
    const transforms = { a: { ...IDENTITY_TRANSFORM, tx: 1 } }
    const settling = { a: { ...IDENTITY_TRANSFORM, tx: 2 } }
    const transformsCopy = { ...transforms, a: { ...transforms.a } }
    const settlingCopy = { ...settling, a: { ...settling.a } }
    settledTransforms(transforms, settling)
    expect(transforms).toEqual(transformsCopy)
    expect(settling).toEqual(settlingCopy)
  })
})

describe('poseOffsetFor', () => {
  it('is identity at rest and the settling offset for an untouched handle', () => {
    const settling = { p2: { ...IDENTITY_TRANSFORM, tx: 3 } }
    expect(poseOffsetFor('p1', null, {})).toEqual(IDENTITY_TRANSFORM)
    expect(poseOffsetFor('p2', null, settling)).toEqual(settling.p2)
  })

  it('rides the solved drag delta on top of the offset still owed to the grabbed part', () => {
    const doc = docWith(instance('p1', { transform: { ...IDENTITY_TRANSFORM, tx: 10 } }))
    const dragged = dragTranslate(beginManipulation(doc, 'p1')!, [3, 0, 0])
    const session = setDragSolvedPose(
      dragged,
      { ...IDENTITY_TRANSFORM, tx: 13 },
      { ...IDENTITY_TRANSFORM, tx: 10 },
    )
    const owed = { p1: { ...IDENTITY_TRANSFORM, tx: 2 } }
    // The solved delta is 3 over the seed; the owed 2 composes onto it.
    expect(poseOffsetFor('p1', session, owed).tx).toBeCloseTo(5, 9)
  })
})

describe('drawnPose', () => {
  it('is the baked pose at rest', () => {
    const transforms = { p1: { ...IDENTITY_TRANSFORM, tx: 10 } }
    expect(drawnPose('p1', null, transforms, {}).tx).toBeCloseTo(10, 9)
  })

  it('carries a settling offset onto the baked pose', () => {
    const transforms = { p1: { ...IDENTITY_TRANSFORM, tx: 10 } }
    const settling = { p1: { ...IDENTITY_TRANSFORM, tx: 3 } }
    expect(drawnPose('p1', null, transforms, settling).tx).toBeCloseTo(13, 9)
  })

  it('carries the solved drag delta over the settling offset', () => {
    const doc = docWith(instance('p1', { transform: { ...IDENTITY_TRANSFORM, tx: 10 } }))
    const dragged = dragTranslate(beginManipulation(doc, 'p1')!, [3, 0, 0])
    const session = setDragSolvedPose(
      dragged,
      { ...IDENTITY_TRANSFORM, tx: 13 },
      { ...IDENTITY_TRANSFORM, tx: 10 },
    )
    const transforms = { p1: { ...IDENTITY_TRANSFORM, tx: 10 } }
    const settling = { p1: { ...IDENTITY_TRANSFORM, tx: 2 } }
    expect(drawnPose('p1', session, transforms, settling).tx).toBeCloseTo(15, 9)
  })
})

describe('beginBodyManipulation', () => {
  it('returns a session with a dragObjective', () => {
    const doc = docWith(instance('p1'))
    const worldGrab: [number, number, number] = [1, 2, 3]
    const session = beginPartManipulation(doc, 'p1', worldGrab, IDENTITY_TRANSFORM)!
    expect(session).not.toBeNull()
    expect(session.dragObjective).toBeDefined()
    expect(session.dragObjective!.handle).toBe('p1')
    expect(session.dragObjective!.localGrab).toEqual([1, 2, 3])
    expect(session.dragObjective!.target).toEqual([1, 2, 3])
    expect(session.seed).toEqual(IDENTITY_TRANSFORM)
    expect(session.current).toEqual(IDENTITY_TRANSFORM)
    expect(session.poseObjective).toBeUndefined()
  })

  it('returns null for a fixed instance', () => {
    const doc = docWith(instance('p1', { fixed: true }))
    expect(beginPartManipulation(doc, 'p1', [0, 0, 0], IDENTITY_TRANSFORM)).toBeNull()
  })

  it('returns null for an unknown handle', () => {
    const doc = docWith(instance('p1'))
    expect(beginPartManipulation(doc, 'nope', [0, 0, 0], IDENTITY_TRANSFORM)).toBeNull()
  })
})
