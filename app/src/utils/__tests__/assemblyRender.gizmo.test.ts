// Where the assembly triad sits: the part-frame bounding-box centre carried by
// the drawn pose. Every fixture bakes its vertices through the solved pose, as
// solveAssembly does worker-side, so the helper never sees part-local vertices.

import { describe, it, expect } from 'vitest'
import type { PartInstance, PartResult, Transform3D } from '@/types/cad'
import {
  cachedPartLocalBoxCentre,
  drawnPoseTable,
  getAssemblyPartGroups,
  gizmoFrame,
  partLocalBoxCentre,
} from '@/utils/assemblyRender'
import type { ManipulationSession } from '@/utils/partManipulation'
import { computeVertexBounds } from '@/utils/geometry/vertexBounds'
import {
  IDENTITY_TRANSFORM,
  makeTransform,
  quatFromAxisAngle,
  transformPoint,
  type Vec3,
} from '@/utils/transform3d'

const DEG = Math.PI / 180

// A translation plus a 30 degree turn about Z, the pose the fixtures bake at.
const SOLVED = makeTransform([200, -40, 15], quatFromAxisAngle([0, 0, 1], 30 * DEG))

function instance(handle: string, extra: Partial<PartInstance> = {}): PartInstance {
  return { handle, doc_id: `doc-${handle}`, doc_rev: 1, transform: { ...IDENTITY_TRANSFORM }, ...extra }
}

function bake(local: Vec3[], pose: Transform3D): Float32Array {
  return new Float32Array(local.flatMap(p => transformPoint(pose, p)))
}

function partResult(handle: string, index: number, local: Vec3[], pose: Transform3D, extra: Partial<PartResult> = {}): PartResult {
  return {
    id: `${handle}:body_${index}`,
    created_by: handle,
    modified_by: [],
    mesh: { vertices: bake(local, pose), faces: new Uint32Array([0, 1, 2]) },
    ...extra,
  }
}

// A box from x 0..100, y 0..20, z 0..10 with the part origin at one corner.
const BAR: Vec3[] = [
  [0, 0, 0], [100, 0, 0], [100, 20, 0], [0, 20, 0],
  [0, 0, 10], [100, 0, 10], [100, 20, 10], [0, 20, 10],
]

// An L profile (one long leg along x, a short one up y), extruded 5 in z. Not
// symmetric about its box centre, so the part-frame box and the world box of
// the turned body have different centres.
const ELL: Vec3[] = [
  [0, 0, 0], [100, 0, 0], [100, 10, 0], [10, 10, 0], [10, 60, 0], [0, 60, 0],
  [0, 0, 5], [100, 0, 5], [100, 10, 5], [10, 10, 5], [10, 60, 5], [0, 60, 5],
]

function session(handle: string, seed: Transform3D, current: Transform3D): ManipulationSession {
  return { handle, seed, current }
}

function expectVec(actual: Vec3 | null | undefined, expected: Vec3): void {
  expect(actual).not.toBeNull()
  for (let i = 0; i < 3; i++) expect(actual![i]).toBeCloseTo(expected[i], 4)
}

describe('partLocalBoxCentre', () => {
  it('finds the part-frame centre of world-baked vertices', () => {
    const parts = { 'p1:body_0': partResult('p1', 0, BAR, SOLVED) }
    const groups = getAssemblyPartGroups(parts, [instance('p1')], null, new Set())
    expectVec(partLocalBoxCentre(groups[0].items, SOLVED), [50, 10, 5])
  })

  it('is the part-frame box, not the world box of the turned body', () => {
    const parts = { 'p1:body_0': partResult('p1', 0, ELL, SOLVED) }
    const groups = getAssemblyPartGroups(parts, [instance('p1')], null, new Set())
    const local = partLocalBoxCentre(groups[0].items, SOLVED)!
    expectVec(local, [50, 30, 2.5])
    const world = computeVertexBounds(groups[0].items[0].mesh.vertices)!
    const worldCentre: Vec3 = [
      (world.min[0] + world.max[0]) / 2,
      (world.min[1] + world.max[1]) / 2,
      (world.min[2] + world.max[2]) / 2,
    ]
    const anchor = transformPoint(SOLVED, local)
    expect(Math.hypot(anchor[0] - worldCentre[0], anchor[1] - worldCentre[1])).toBeGreaterThan(1)
  })

  it('spans every leaf of a sub-assembly and skips hidden bodies', () => {
    const parts = {
      'sub:body_0': partResult('sub', 0, [[0, 0, 0], [10, 10, 10], [0, 10, 0]], SOLVED, { leaf_path: 'a' }),
      'sub:body_1': partResult('sub', 1, [[90, 0, 0], [100, 10, 10], [90, 10, 0]], SOLVED, { leaf_path: 'b' }),
    }
    const groups = getAssemblyPartGroups(parts, [instance('sub')], null, new Set())
    expectVec(partLocalBoxCentre(groups[0].items, SOLVED), [50, 5, 5])
    const oneHidden = groups[0].items.map((item, i) => (i === 1 ? { ...item, visible: false } : item))
    expectVec(partLocalBoxCentre(oneHidden, SOLVED), [5, 5, 5])
  })

  it('is null with no vertex data', () => {
    expect(partLocalBoxCentre([], SOLVED)).toBeNull()
    expect(partLocalBoxCentre([{ visible: true, mesh: { vertices: new Float32Array(), faces: new Uint32Array() } }], SOLVED)).toBeNull()
  })
})

describe('gizmoFrame', () => {
  const parts = { 'p1:body_0': partResult('p1', 0, BAR, SOLVED) }
  const solved = { p1: SOLVED }

  it('sits at the box centre at rest, and the pose is applied once', () => {
    const groups = getAssemblyPartGroups(parts, [instance('p1')], null, new Set(['p1']), {}, { solvedTransforms: solved })
    const frame = gizmoFrame('p1', groups, drawnPoseTable(solved, null, {}), solved, [instance('p1')])!
    expectVec(frame.anchor, transformPoint(SOLVED, [50, 10, 5]))
    // The double-pose regression: posing the centre of already-posed vertices.
    const world = computeVertexBounds(groups[0].items[0].mesh.vertices)!
    const rawCentre: Vec3 = [
      (world.min[0] + world.max[0]) / 2,
      (world.min[1] + world.max[1]) / 2,
      (world.min[2] + world.max[2]) / 2,
    ]
    const doubled = transformPoint(SOLVED, rawCentre)
    expect(Math.hypot(frame.anchor[0] - doubled[0], frame.anchor[1] - doubled[1])).toBeGreaterThan(1)
    const q = frame.orientation
    expect(q[2]).toBeCloseTo(Math.sin(15 * DEG), 6)
    expect(q[3]).toBeCloseTo(Math.cos(15 * DEG), 6)
  })

  it('rides a live drag and a settling offset through the drawn pose', () => {
    const current = makeTransform([210, -40, 15], quatFromAxisAngle([0, 0, 1], 120 * DEG))
    const drag = session('p1', SOLVED, current)
    const groups = getAssemblyPartGroups(parts, [instance('p1')], drag, new Set(['p1']), {}, { solvedTransforms: solved })
    const drawn = drawnPoseTable(solved, drag, {})
    const frame = gizmoFrame('p1', groups, drawn, solved, [instance('p1')])!
    expectVec(frame.anchor, transformPoint(drawn.p1, [50, 10, 5]))
    // The triad turns with the drag: 120 degrees about Z, a 60 degree half angle.
    expect(frame.orientation[2]).toBeCloseTo(Math.sin(60 * DEG), 6)
    expect(frame.orientation[3]).toBeCloseTo(Math.cos(60 * DEG), 6)
    // The offset leaves the part-frame centre alone.
    expectVec(cachedPartLocalBoxCentre(groups[0].items, SOLVED), [50, 10, 5])

    const settling = { p1: { ...IDENTITY_TRANSFORM, tz: 3 } }
    const settled = getAssemblyPartGroups(parts, [instance('p1')], null, new Set(['p1']), settling, { solvedTransforms: solved })
    const settledDrawn = drawnPoseTable(solved, null, settling)
    const sFrame = gizmoFrame('p1', settled, settledDrawn, solved, [instance('p1')])!
    const atRest = transformPoint(SOLVED, [50, 10, 5])
    expectVec(sFrame.anchor, [atRest[0], atRest[1], atRest[2] + 3])
  })

  it('falls back to the drawn origin with no mesh, and to the placed pose before a solve', () => {
    const empty = { 'p1:body_0': { id: 'p1:body_0', created_by: 'p1', modified_by: [], mesh: { vertices: new Float32Array(), faces: new Uint32Array() } } }
    const groups = getAssemblyPartGroups(empty, [instance('p1')], null, new Set(['p1']))
    expectVec(gizmoFrame('p1', groups, drawnPoseTable(solved, null, {}), solved, [instance('p1')])!.anchor, [200, -40, 15])

    const placed = instance('p1', { transform: { ...IDENTITY_TRANSFORM, tz: 7 } })
    const unsolved = getAssemblyPartGroups(empty, [placed], null, new Set(['p1']))
    expectVec(gizmoFrame('p1', unsolved, {}, {}, [placed])!.anchor, [0, 0, 7])
  })

  it('draws no triad for a hidden part or with no selection', () => {
    const hidden = instance('p1', { visible: false })
    const groups = getAssemblyPartGroups(parts, [hidden], null, new Set(['p1']))
    expect(groups).toHaveLength(0)
    expect(gizmoFrame('p1', groups, drawnPoseTable(solved, null, {}), solved, [hidden])).toBeNull()
    expect(gizmoFrame(null, groups, {}, solved, [hidden])).toBeNull()
  })
})

describe('cachedPartLocalBoxCentre', () => {
  it('reuses the centre across drag frames and recomputes on a re-bake', () => {
    const parts = { 'p1:body_0': partResult('p1', 0, BAR, SOLVED) }
    const solved = { p1: SOLVED }
    const frame = (current: Transform3D) =>
      getAssemblyPartGroups(parts, [instance('p1')], session('p1', SOLVED, current), new Set(['p1']), {}, { solvedTransforms: solved })
    const a = frame({ ...SOLVED, tx: 205 })
    const b = frame({ ...SOLVED, tx: 230 })
    // Each frame builds fresh groups and item arrays over the same meshes.
    expect(b[0].items).not.toBe(a[0].items)
    const first = cachedPartLocalBoxCentre(a[0].items, SOLVED)
    expect(cachedPartLocalBoxCentre(b[0].items, SOLVED)).toBe(first)

    // A new solve re-bakes the meshes at a new pose: new vertices, new centre object.
    const moved = makeTransform([0, 0, 0], quatFromAxisAngle([1, 0, 0], 90 * DEG))
    const rebaked = getAssemblyPartGroups({ 'p1:body_0': partResult('p1', 0, BAR, moved) }, [instance('p1')], null, new Set(['p1']))
    const again = cachedPartLocalBoxCentre(rebaked[0].items, moved)
    expect(again).not.toBe(first)
    expectVec(again, [50, 10, 5])
    // The same meshes asked about under another bake pose miss as well.
    const misread = cachedPartLocalBoxCentre(b[0].items, moved)
    expect(misread).not.toBe(first)
    // Those meshes were baked at SOLVED, so reading them through `moved` lands
    // elsewhere: proof the entry was recomputed, not reused.
    expect(Math.hypot(misread![0] - 50, misread![1] - 10, misread![2] - 5)).toBeGreaterThan(1)
  })
})
