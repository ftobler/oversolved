// The one anchor posing function: part-frame anchors in, posed anchors out. The
// editor, the drive and the composite flattening all read anchors through it, so
// its arithmetic is pinned here once.

import { describe, it, expect } from 'vitest'
import { localAnchorPose, poseAnchor, poseAnchorTable, posedAnchor, solvedAnchors } from '../anchorPose'
import type { Anchor, AnchorPose } from '../partBundle'
import { ASSEMBLY_BUILTIN_ANCHORS, ASSEMBLY_HANDLE } from '@/utils/assemblyBuiltins'
import { canonicalPerp } from '@/utils/mateOrientation'
import { IDENTITY_TRANSFORM, makeTransform, quatFromAxisAngle } from '@/utils/transform3d'

const DEG = Math.PI / 180

function expectVec(actual: readonly number[] | undefined, expected: readonly number[]): void {
  expect(actual).toBeDefined()
  for (let i = 0; i < 3; i++) expect(actual![i]).toBeCloseTo(expected[i], 9)
}

// A quarter turn about +Z, then lifted 3 in z.
const TURN = makeTransform([0, 0, 3], quatFromAxisAngle([0, 0, 1], 90 * DEG))

const LOCAL: AnchorPose = { kind: 'plane', point: [1, 0, 0], axis: [1, 0, 0], x_axis: [0, 0, 1] }

describe('poseAnchor', () => {
  it('moves the point by rotation and translation and turns both directions', () => {
    const posed = poseAnchor(LOCAL, TURN)
    expect(posed.kind).toBe('plane')
    expectVec(posed.point, [0, 1, 3])
    expectVec(posed.axis, [0, 1, 0])  // a direction takes no translation
    expectVec(posed.x_axis, [0, 0, 1])
  })

  it('leaves an absent roll frame absent rather than inventing one', () => {
    const { x_axis: _dropped, ...bare } = LOCAL
    expect('x_axis' in poseAnchor(bare, TURN)).toBe(false)
  })
})

describe('localAnchorPose', () => {
  it('fixes the roll frame from the LOCAL axis, so it turns with the part', () => {
    const anchor: Anchor = {
      kind: 'line', point: [0, 2, 0], axis: [0, 1, 0], geom_hash: 'g', created_by: 'f',
    }
    const local = localAnchorPose(anchor)
    expect(local).toEqual({ kind: 'line', point: [0, 2, 0], axis: [0, 1, 0], x_axis: canonicalPerp([0, 1, 0]) })
    // Straight to a pose is the same as local then posed.
    expect(posedAnchor(anchor, TURN)).toEqual(poseAnchor(local, TURN))
  })
})

describe('poseAnchorTable', () => {
  it('poses every part row at its own pose', () => {
    const table = poseAnchorTable(
      { p1: { a: LOCAL }, p2: { a: LOCAL } },
      { p1: TURN, p2: makeTransform([-5, 0, 0], [0, 0, 0, 1]) },
    )
    expectVec(table.p1.a.point, [0, 1, 3])
    expectVec(table.p2.a.point, [-4, 0, 0])
  })

  it('passes the assembly frame through: its built-ins are already world space', () => {
    const table = poseAnchorTable(
      { [ASSEMBLY_HANDLE]: ASSEMBLY_BUILTIN_ANCHORS, p1: { a: LOCAL } },
      { p1: TURN },
    )
    expect(table[ASSEMBLY_HANDLE]).toBe(ASSEMBLY_BUILTIN_ANCHORS)
  })

  it('re-poses only the row whose pose changed', () => {
    const local = { p1: { a: LOCAL }, p2: { a: LOCAL } }
    const first = poseAnchorTable(local, { p1: TURN, p2: IDENTITY_TRANSFORM })
    // A drag tick hands fresh pose objects; p2's numbers did not move.
    const moved = makeTransform([0, 0, 9], quatFromAxisAngle([0, 0, 1], 90 * DEG))
    const second = poseAnchorTable(local, { p1: moved, p2: { ...IDENTITY_TRANSFORM } })
    expect(second.p2).toBe(first.p2)
    expect(second.p1).not.toBe(first.p1)
    expectVec(second.p1.a.point, [0, 1, 9])
  })
})

describe('solvedAnchors', () => {
  it('is the reply posed at its own solved transforms', () => {
    const posed = solvedAnchors({ localAnchors: { p1: { a: LOCAL } }, transforms: { p1: TURN } })
    expect(posed.p1.a).toEqual(poseAnchor(LOCAL, TURN))
  })
})
