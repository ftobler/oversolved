// Where the assembly triad sits: the part-frame bounding-box centre carried by
// the drawn pose. Every fixture bakes its vertices through the solved pose, as
// solveAssembly does worker-side, so the helper never sees part-local vertices.

import { describe, it, expect } from 'vitest'
import type { PartInstance, PartResult, Transform3D } from '@/types/cad'
import {
  cachedPartLocalBox,
  drawnPartsCentre,
  drawnPoseTable,
  getAssemblyPartGroups,
  gizmoFrame,
  partLocalBox,
} from '@/utils/assemblyRender'
import type { ManipulationSession } from '@/utils/partManipulation'
import { boundsCentre, computeVertexBounds } from '@/utils/geometry/vertexBounds'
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

function part(handle: string, index: number, local: Vec3[], pose: Transform3D, extra: Partial<PartResult> = {}): PartResult {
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
  return { handle, seed, base: seed, current }
}

function expectVec(actual: Vec3 | null | undefined, expected: Vec3): void {
  expect(actual).not.toBeNull()
  for (let i = 0; i < 3; i++) expect(actual![i]).toBeCloseTo(expected[i], 4)
}

function partLocalBoxCentre(...args: Parameters<typeof partLocalBox>): Vec3 | null {
  const box = partLocalBox(...args)
  return box && boundsCentre(box)
}

describe('partLocalBox', () => {
  it('finds the part-frame centre of world-baked vertices', () => {
    const parts = { 'p1:body_0': part('p1', 0, BAR, SOLVED) }
    const groups = getAssemblyPartGroups(parts, [instance('p1')], null, new Set())
    expectVec(partLocalBoxCentre(groups[0].items, SOLVED), [50, 10, 5])
  })

  it('is the part-frame box, not the world box of the turned body', () => {
    const parts = { 'p1:body_0': part('p1', 0, ELL, SOLVED) }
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
      'sub:body_0': part('sub', 0, [[0, 0, 0], [10, 10, 10], [0, 10, 0]], SOLVED, { leaf_path: 'a' }),
      'sub:body_1': part('sub', 1, [[90, 0, 0], [100, 10, 10], [90, 10, 0]], SOLVED, { leaf_path: 'b' }),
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
  const parts = { 'p1:body_0': part('p1', 0, BAR, SOLVED) }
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
    expectVec(boundsCentre(cachedPartLocalBox(groups[0].items, SOLVED)!), [50, 10, 5])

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

describe('drawnPartsCentre', () => {
  // A second part away from the first, turned the other way.
  const OTHER = makeTransform([-60, 90, 200], quatFromAxisAngle([1, 0, 0], 50 * DEG))
  const instances = [instance('p1'), instance('p2', { transform: OTHER })]
  const solved = { p1: SOLVED, p2: OTHER }
  const parts = {
    'p1:body_0': part('p1', 0, ELL, SOLVED),
    'p2:body_0': part('p2', 0, BAR, OTHER),
  }
  const groupsOf = (list: PartInstance[]) =>
    getAssemblyPartGroups(parts, list, null, new Set(), {}, { solvedTransforms: solved })

  it('is the triad anchor for one part, at rest and while it settles', () => {
    const groups = groupsOf(instances)
    const triad = gizmoFrame('p1', groups, solved, solved, instances)!
    expectVec(drawnPartsCentre(['p1'], groups, solved, solved, instances), triad.anchor)

    const drawn = drawnPoseTable(solved, null, { p1: { ...IDENTITY_TRANSFORM, tz: 30 } })
    const settling = gizmoFrame('p1', groups, drawn, solved, instances)!
    expect(settling.anchor[2]).toBeCloseTo(triad.anchor[2] + 30, 4)
    expectVec(drawnPartsCentre(['p1'], groups, drawn, solved, instances), settling.anchor)
  })

  it('is the middle of the common box for two parts', () => {
    // Boxes 0..100 and 300..400 along x: the middle of both is 200, wherever
    // each part has its origin.
    const far = makeTransform([300, 0, 0], [0, 0, 0, 1])
    const poses = { p1: IDENTITY_TRANSFORM, p2: far }
    const pair = [instance('p1'), instance('p2', { transform: far })]
    const groups = getAssemblyPartGroups({
      'p1:body_0': part('p1', 0, BAR, IDENTITY_TRANSFORM),
      'p2:body_0': part('p2', 0, BAR, far),
    }, pair, null, new Set())
    expectVec(drawnPartsCentre(['p1', 'p2'], groups, poses, poses, pair), [200, 10, 5])
  })

  it('counts a hidden or unloaded part by its origin', () => {
    const at = makeTransform([300, 50, 5], [0, 0, 0, 1])
    const poses = { p1: IDENTITY_TRANSFORM, p2: at }
    const bar = { 'p1:body_0': part('p1', 0, BAR, IDENTITY_TRANSFORM) }
    const hidden = [instance('p1'), instance('p2', { transform: at, visible: false })]
    const groups = getAssemblyPartGroups({ ...bar, 'p2:body_0': part('p2', 0, BAR, at) }, hidden, null, new Set())
    expect(groups).toHaveLength(1)
    expectVec(drawnPartsCentre(['p1', 'p2'], groups, poses, poses, hidden), [150, 25, 5])

    // Not solved yet either: the placed transform is the only pose there is.
    const loading = [instance('p1'), instance('p2', { transform: at })]
    const drawn = { p1: IDENTITY_TRANSFORM }
    const oneLoaded = getAssemblyPartGroups(bar, loading, null, new Set())
    expectVec(drawnPartsCentre(['p1', 'p2'], oneLoaded, drawn, drawn, loading), [150, 25, 5])
  })

  it('is null when no handle names a part', () => {
    expect(drawnPartsCentre(['ghost'], groupsOf(instances), solved, solved, instances)).toBeNull()
  })
})

describe('cachedPartLocalBox', () => {
  it('reuses the box across drag frames and recomputes on a re-bake', () => {
    const parts = { 'p1:body_0': part('p1', 0, BAR, SOLVED) }
    const solved = { p1: SOLVED }
    const frame = (current: Transform3D) =>
      getAssemblyPartGroups(parts, [instance('p1')], session('p1', SOLVED, current), new Set(['p1']), {}, { solvedTransforms: solved })
    const a = frame({ ...SOLVED, tx: 205 })
    const b = frame({ ...SOLVED, tx: 230 })
    // Each frame builds fresh groups and item arrays over the same meshes.
    expect(b[0].items).not.toBe(a[0].items)
    const first = cachedPartLocalBox(a[0].items, SOLVED)
    expect(cachedPartLocalBox(b[0].items, SOLVED)).toBe(first)

    // A new solve re-bakes the meshes at a new pose: new vertices, new box object.
    const moved = makeTransform([0, 0, 0], quatFromAxisAngle([1, 0, 0], 90 * DEG))
    const rebaked = getAssemblyPartGroups({ 'p1:body_0': part('p1', 0, BAR, moved) }, [instance('p1')], null, new Set(['p1']))
    const again = cachedPartLocalBox(rebaked[0].items, moved)
    expect(again).not.toBe(first)
    expectVec(boundsCentre(again!), [50, 10, 5])
    // The same meshes asked about under another bake pose miss as well.
    const misread = cachedPartLocalBox(b[0].items, moved)
    expect(misread).not.toBe(first)
    // Those meshes were baked at SOLVED, so reading them through `moved` lands
    // elsewhere: proof the entry was recomputed, not reused.
    const [x, y, z] = boundsCentre(misread!)
    expect(Math.hypot(x - 50, y - 10, z - 5)).toBeGreaterThan(1)
  })
})
