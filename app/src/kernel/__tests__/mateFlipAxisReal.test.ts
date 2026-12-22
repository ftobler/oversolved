/**
 * The drawn flip axis against the REAL mate solver: solve a mate, toggle Flip,
 * solve again, and the part that moved must be the old one turned half a turn
 * about the line `mateFlipAxis` reported before the toggle. This is what makes
 * the line in the viewport true rather than a plausible decoration.
 *
 * Skips when `mate-solver/pkg-node` has not been built, like the other
 * real-kernel harnesses.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import 'fake-indexeddb/auto'
import { solveAssembly, type MateSpec } from '../solveAssembly'
import { freshDb, makeRelay } from '../solveAssemblyTestUtils'
import { solvedAnchors } from '../anchorPose'
import { bundleCachePut } from '../bundleCache'
import { BUNDLE_SCHEMA, type Anchor, type PartBundle } from '../partBundle'
import { loadPkgNodeExport, PKG_MATE } from '../../wasm-kernel/loadPkgNode'
import { buildRollGuide } from '../../utils/rollGuide'
import { mateFlipAxis, type FlipAxis } from '../../utils/flipAxis'
import { dot, normalize, sub } from '../../utils/gizmoMath'
import {
  makeTransform, quatFromAxisAngle, rotateVector, transformQuat, type Vec3,
} from '../../utils/transform3d'
import type { MateFeatureDef, Transform3D } from '../../types/cad'

const solveMate = loadPkgNodeExport<(input: Uint8Array) => Uint8Array>('solve_mate_bytes', PKG_MATE)
const describeReal = solveMate ? describe : describe.skip

const TILT = normalize([1, 2, 2])!

function anchor(kind: Anchor['kind'], point: Vec3, axis: Vec3, id: string): Anchor {
  return { kind, point, axis, geom_hash: `@gdf|${id}`, created_by: 'feat1' }
}

/** A part with a corner off its origin and a face the corner borrows its axis from. */
function bundle(doc_id: string, corner: Vec3, faceAxis: Vec3): PartBundle {
  return {
    doc_id,
    content_hash: '1',
    schema: BUNDLE_SCHEMA,
    bodies: [{
      mesh: {
        vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
        faceIdsPerTriangle: new Uint32Array([0]),
      },
      edges: [],
      entityAnchors: { faces: [], edges: [], vertices: [] },
    }],
    anchors: {
      face: anchor('plane', [0, 0, 0], faceAxis, `${doc_id}-face`),
      corner: anchor('point', corner, [0, 0, 1], `${doc_id}-corner`),
    },
  }
}

const START_A = makeTransform([3, -2, 1], quatFromAxisAngle(normalize([1, 1, 0])!, 0.4))
const START_B = makeTransform([12, 5, -4], quatFromAxisAngle(normalize([0, 1, 3])!, 0.9))

beforeEach(async () => {
  freshDb()
  await bundleCachePut(bundle('doc-a', [4, 1, 2], [0, 0, 1]))
  await bundleCachePut(bundle('doc-b', [-1, 3, 5], TILT))
})

function mateWith(over: Partial<MateFeatureDef>): MateFeatureDef {
  return {
    kind: 'fixed',
    ref_a: { part: 'pa', anchor: 'corner', axis_anchor: 'face' },
    ref_b: { part: 'pb', anchor: 'corner', axis_anchor: 'face' },
    ...over,
  }
}

async function solve(mate: MateFeatureDef, pinned: 'pa' | 'pb', poses: Record<string, Transform3D>) {
  const { relay, partDocs } = makeRelay()
  partDocs.set('doc-a', { kind: 'part', features: [] })
  partDocs.set('doc-b', { kind: 'part', features: [] })
  const parts = [
    { handle: 'pa', doc_id: 'doc-a', transform: poses.pa, fixed: pinned === 'pa' },
    { handle: 'pb', doc_id: 'doc-b', transform: poses.pb, fixed: pinned === 'pb' },
  ]
  const spec: MateSpec = { id: 'm1', ...mate }
  const result = await solveAssembly(parts, { 'doc-a': '1', 'doc-b': '1' }, [spec], relay, solveMate!)
  expect(result.status.mates.m1.error).toBeUndefined()
  expect(result.status.mates.m1.stale).toBe(false)
  // An unconverged pose proves nothing about where the line should be.
  expect(result.status.residualNorm).toBeLessThan(1e-6)
  return { transforms: result.transforms, anchors: solvedAnchors(result) }
}

function apply(t: Transform3D, p: Vec3): Vec3 {
  const r = rotateVector(transformQuat(t), p)
  return [r[0] + t.tx, r[1] + t.ty, r[2] + t.tz]
}

function halfTurn(axis: FlipAxis, p: Vec3): Vec3 {
  const r = rotateVector(quatFromAxisAngle(axis.direction, Math.PI), sub(p, axis.point))
  return [r[0] + axis.point[0], r[1] + axis.point[1], r[2] + axis.point[2]]
}

// Four points that are not coplanar pin a whole rigid pose.
const PROBES: Vec3[] = [[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, 0, 10]]

const CASES: { name: string; mate: Partial<MateFeatureDef>; pinned: 'pa' | 'pb' }[] = [
  { name: 'fixed', mate: {}, pinned: 'pa' },
  { name: 'fixed at 90 degrees', mate: { angle: 90 }, pinned: 'pa' },
  { name: 'fixed with an offset', mate: { offset: { x: 3, y: -4, z: 6 } }, pinned: 'pa' },
  { name: 'fixed with B pinned, so A moves', mate: { angle: 30, offset: { x: 3, y: -4, z: 6 } }, pinned: 'pb' },
  { name: 'rotating locked at an angle', mate: { kind: 'rotating', angle: 90, offset: 5 }, pinned: 'pa' },
]

describeReal('the drawn flip axis against the real solver', () => {
  for (const { name, mate: over, pinned } of CASES) {
    for (const from of [undefined, true] as const) {
      it(`${name}: Flip turned ${from ? 'off' : 'on'} is a half turn about the line`, async () => {
        const moving = pinned === 'pa' ? 'pb' : 'pa'
        const before = await solve(mateWith({ ...over, flip: from }), pinned, { pa: START_A, pb: START_B })
        const axis = mateFlipAxis(mateWith({ ...over, flip: from }), before.anchors)!
        const flipped = mateWith({ ...over, flip: from ? undefined : true })
        const after = await solve(flipped, pinned, before.transforms)

        for (const probe of PROBES) {
          const expected = halfTurn(axis, apply(before.transforms[moving], probe))
          const actual = apply(after.transforms[moving], probe)
          for (let i = 0; i < 3; i++) expect(actual[i]).toBeCloseTo(expected[i], 3)
        }
        // The same line after the toggle, so it never jumps under the switch.
        const again = mateFlipAxis(flipped, after.anchors)!
        for (let i = 0; i < 3; i++) {
          expect(again.point[i]).toBeCloseTo(axis.point[i], 3)
          expect(again.direction[i]).toBeCloseTo(axis.direction[i], 3)
        }
      })
    }
  }

  it('a sliding mate keeps the line\'s direction and turns the part\'s orientation about it', async () => {
    // Where along its axis the part comes to rest is free, so only the
    // orientation is the mate's to fix. No roll is authored here: from some
    // seeds a sliding solve stalls in a local minimum
    // (bug-sliding-mate-local-minimum), which is not this test's subject.
    const sliding = mateWith({ kind: 'sliding' })
    const flipped = mateWith({ kind: 'sliding', flip: true })
    const before = await solve(sliding, 'pa', { pa: START_A, pb: START_B })
    const axis = mateFlipAxis(sliding, before.anchors)!
    const after = await solve(flipped, 'pa', before.transforms)
    const turn = quatFromAxisAngle(axis.direction, Math.PI)
    for (const v of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]) {
      const expected = rotateVector(turn, rotateVector(transformQuat(before.transforms.pb), v))
      const actual = rotateVector(transformQuat(after.transforms.pb), v)
      for (let i = 0; i < 3; i++) expect(actual[i]).toBeCloseTo(expected[i], 3)
    }
  })

  it('the roll guide\'s tip lies on the flip axis of a solved mate', async () => {
    for (const angle of [0, 90, 215]) {
      for (const flip of [undefined, true]) {
        const mate = mateWith({ angle, flip })
        const { anchors } = await solve(mate, 'pa', { pa: START_A, pb: START_B })
        const axis = mateFlipAxis(mate, anchors)!
        const face = anchors.pa.face
        const guide = buildRollGuide(anchors.pa.corner.point, face.axis, face.x_axis!, angle, 1)!
        const arm = sub(guide.tip, axis.point)
        expect(dot(arm, axis.direction)).toBeCloseTo(1, 3)
      }
    }
  })
})
