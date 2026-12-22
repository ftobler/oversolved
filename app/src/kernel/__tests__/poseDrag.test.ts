// The triad's live solve through the REAL mate solver, tick by tick: each
// gesture below once threw the part or stopped following the ring. Skips when
// `mate-solver/pkg-node` has not been built.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { identity } from '@/__tests__/fixtures'
import type { Transform3D } from '@/types/cad'
import { ASSEMBLY_ORIGIN_ID } from '@/utils/assemblyBuiltins'
import {
  makeTransform, rotateTransformAboutPoint, rotateVector,
  translateTransform, type Quat, type Vec3,
} from '@/utils/transform3d'
import type { MateSolveBytes } from '@/wasm-kernel/wasmTypes'
import { loadPkgNodeExport, PKG_MATE } from '../../wasm-kernel/loadPkgNode'
import { bundleCachePut, resetBundleDbConnection } from '../bundleCache'
import { BUNDLE_SCHEMA, type Anchor, type PartBundle } from '../partBundle'
import type { PoseDrag } from '../poseDrag'
import { MATE_RESIDUAL_TOL } from '@/utils/core/assemblyStatus'
import { solveAssembly, type AssemblyBuildResponse, type MateSpec } from '../solveAssembly'
import type { RelayService } from '../worker/solverProtocol'

const solveLive = loadPkgNodeExport<MateSolveBytes>('solve_mate_bytes_live', PKG_MATE)
const solveFull = loadPkgNodeExport<MateSolveBytes>('solve_mate_bytes', PKG_MATE)
const describeReal = solveLive ? describe : describe.skip

const DEG = Math.PI / 180
const X: Vec3 = [1, 0, 0]
const Z: Vec3 = [0, 0, 1]
const OBLIQUE: Vec3 = [1 / 3, 2 / 3, 2 / 3]

const quat = (t: Transform3D): Quat => [t.qx, t.qy, t.qz, t.qw]

function worldPoint(t: Transform3D, p: Vec3): Vec3 {
  const r = rotateVector(quat(t), p)
  return [r[0] + t.tx, r[1] + t.ty, r[2] + t.tz]
}

/** Degrees between two orientations. */
function apart(a: Transform3D, b: Transform3D): number {
  const dot = Math.abs(a.qx * b.qx + a.qy * b.qy + a.qz * b.qz + a.qw * b.qw)
  return 2 * Math.acos(Math.min(1, dot)) / DEG
}

const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/** The signed turn about Z in degrees, unwrapped to the turn nearest `near`. */
function spinZ(t: Transform3D, near: number): number {
  const deg = 2 * Math.atan2(t.qz, t.qw) / DEG
  return deg + 360 * Math.round((near - deg) / 360)
}

// Two anchors, so a hinge can sit away from the box centre a ring turns about.
const anchor = (point: Vec3, axis: Vec3): Anchor =>
  ({ kind: 'circle', point, axis, geom_hash: 'h', created_by: 'feat1' })

const BUNDLE: PartBundle = {
  doc_id: 'doc', content_hash: '1', schema: BUNDLE_SCHEMA,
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
    hub: anchor([0, 0, 0], Z), side: anchor([0, 0, 0], X),
    // The four-bar's pins, at their distance along the link.
    ...Object.fromEntries([0, 30, 80, 90, 100].map(x => [`x${x}`, anchor([x, 0, 0], Z)])),
  },
}

const relay: RelayService = {
  requestPartDoc: async () => ({ kind: 'part', features: [] }),
  requestBuildBundle: async () => { throw new Error('should not build: bundles are pre-cached') },
}

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  resetBundleDbConnection()
  await bundleCachePut(BUNDLE)
})

interface Bench {
  mates?: MateSpec[]
  // Poses by handle; `ground` is the fixed one.
  poses: Record<string, Transform3D>
  // The pivot of the gesture, in the part's own frame.
  pivot: Vec3
  solve?: MateSolveBytes
}

/** One gesture on `p1`: every tick starts from the pose the last one left. */
function gesture({ mates = [], poses, pivot, solve = solveLive! }: Bench) {
  const base = poses.p1
  const world = worldPoint(base, pivot)
  const parts = Object.entries(poses).map(([handle, transform]) =>
    ({ handle, doc_id: 'doc', transform, ...(handle === 'ground' && { fixed: true }) }))
  let current = { ...poses }
  const tick = async (kind: PoseDrag['kind'], target: Transform3D): Promise<AssemblyBuildResponse> => {
    const res = await solveAssembly(parts, { doc: '1' }, mates, relay, solve, undefined, {
      handle: 'p1', kind, pivot, target, current,
    })
    current = { ...current, ...res.transforms }
    return res
  }
  return {
    world,
    pose: () => current.p1,
    all: () => current,
    turn: async (axis: Vec3, deg: number) => {
      const target = rotateTransformAboutPoint(base, axis, deg * DEG, world)
      return { target, res: await tick('turn', target) }
    },
    slide: async (delta: Vec3) => tick('slide', translateTransform(base, delta)),
  }
}

const mate = (kind: MateSpec['kind'], b = 'hub', extra: Partial<MateSpec> = {}): MateSpec => ({
  id: 'm1', kind, ref_a: { part: 'ground', anchor: b }, ref_b: { part: 'p1', anchor: b }, ...extra,
})

const FAR = makeTransform([1000, 500, 0], [0, 0, 0, 1])
const SWEEP = Array.from({ length: 24 }, (_, i) => (i + 1) * 15)

describeReal('a ring on a free part', () => {
  // The headline bug: from a frame 1000 mm off, a 15 degree ring threw the part
  // 291 mm and a quarter turn 1588 mm.
  it.each([['at the origin', identity()], ['far from the origin', FAR]])(
    'turns the part about the pivot and moves it nowhere, %s', async (_name, base) => {
      const g = gesture({ poses: { p1: base }, pivot: [20, 10, 5] })
      for (const deg of SWEEP) {
        const { target } = await g.turn(OBLIQUE, deg)
        expect(distance(worldPoint(g.pose(), [20, 10, 5]), g.world)).toBeLessThan(1e-3)
        expect(apart(g.pose(), target)).toBeLessThan(0.05)
      }
    })

  it.each([90, -90, 180])('reaches %d degrees about X in one jump', async (deg) => {
    const g = gesture({ poses: { p1: identity() }, pivot: [20, 10, 5] })
    const { target } = await g.turn(X, deg)
    expect(apart(g.pose(), target)).toBeLessThan(0.05)
    expect(distance(worldPoint(g.pose(), [20, 10, 5]), g.world)).toBeLessThan(1e-3)
  })
})

describeReal('a ring on a mated part', () => {
  const poses = { ground: FAR, p1: FAR }

  it('swings a hinged part about its hinge, a full turn', async () => {
    const g = gesture({ mates: [mate('rotating')], poses, pivot: [40, 0, 0] })
    for (const deg of SWEEP) {
      await g.turn(Z, deg)
      expect(spinZ(g.pose(), deg)).toBeCloseTo(deg, 1)
      expect(distance(worldPoint(g.pose(), [0, 0, 0]), [1000, 500, 0])).toBeLessThan(1e-3)
    }
  })

  // A forbidden turn used to be paid for along whatever the mate left free.
  it.each(['sliding', 'fixed'] as const)('leaves a %s part exactly where it is', async (kind) => {
    const g = gesture({ mates: [mate(kind, 'side')], poses, pivot: [40, 10, 0] })
    for (const deg of SWEEP) {
      await g.turn(OBLIQUE, deg)
      expect(distance(worldPoint(g.pose(), [40, 10, 0]), g.world)).toBeLessThan(1e-3)
      expect(apart(g.pose(), FAR)).toBeLessThan(0.01)
    }
  })

  it('keeps a parallel part in place while it takes only the turn the mate allows', async () => {
    const g = gesture({ mates: [mate('parallel')], poses, pivot: [40, 10, 0] })
    for (const deg of SWEEP) {
      await g.turn(X, deg)
      expect(distance(worldPoint(g.pose(), [40, 10, 0]), g.world)).toBeLessThan(1e-3)
      expect(rotateVector(quat(g.pose()), Z)[2]).toBeGreaterThan(0.999999)
    }
  })

  // The pose must answer the pointer, not the way the pointer got there.
  it.each(['rotating', 'spherical', 'parallel'] as const)(
    'lands a %s part on the same pose by steps and in one jump', async (kind) => {
      const bench = { mates: [mate(kind)], poses, pivot: [40, 10, 0] as Vec3 }
      const stepped = gesture(bench)
      for (const deg of [15, 30, 45, 60, 75, 90, 105, 120]) await stepped.turn(OBLIQUE, deg)
      const jumped = gesture(bench)
      await jumped.turn(OBLIQUE, 120)
      expect(apart(stepped.pose(), jumped.pose())).toBeLessThan(0.5)
      expect(distance(worldPoint(stepped.pose(), [0, 0, 0]), worldPoint(jumped.pose(), [0, 0, 0]))).toBeLessThan(0.5)
    })

  it('stops at a hinge limit, holds there, and follows back out of it', async () => {
    const limited = mate('rotating', 'hub', { limit_min: -40, limit_max: 40 })
    const g = gesture({ mates: [limited], poses, pivot: [40, 0, 0] })
    for (const deg of [20, 39, 60, 90, 120, 60, 30, 0, -30, -80]) {
      await g.turn(Z, deg)
      const want = Math.max(-40, Math.min(40, deg))
      expect(Math.abs(spinZ(g.pose(), 0) - want)).toBeLessThan(0.2)
    }
  })

  it('carries a geared neighbour at its ratio', async () => {
    const other = makeTransform([1100, 500, 0], [0, 0, 0, 1])
    const mates: MateSpec[] = [
      mate('rotating'),
      { id: 'm2', kind: 'rotating', ref_a: { part: 'post', anchor: 'hub' }, ref_b: { part: 'p2', anchor: 'hub' } },
      { id: 'm3', kind: 'copy_rotation', ref_a: { part: 'p1', anchor: 'hub' }, ref_b: { part: 'p2', anchor: 'hub' }, ratio: 2 },
      { id: 'm4', kind: 'fixed', ref_a: { part: 'ground', anchor: 'hub' }, ref_b: { part: 'post', anchor: 'hub' }, offset: { x: 100, y: 0, z: 0 } },
    ]
    const g = gesture({ mates, poses: { ...poses, p2: other, post: other }, pivot: [40, 0, 0] })
    for (const deg of [10, 20, 30, 40, 50, 60]) {
      await g.turn(Z, deg)
      expect(spinZ(g.pose(), deg)).toBeCloseTo(deg, 1)
      expect(spinZ(g.all().p2, 2 * deg)).toBeCloseTo(2 * deg, 1)
    }
  })
})

describeReal('an arrow on a part', () => {
  it('slides a free part without turning it', async () => {
    const g = gesture({ poses: { p1: FAR }, pivot: [20, 10, 5] })
    for (const x of [5, 50, 500, 0]) {
      await g.slide([x, -x, 0])
      expect(distance(worldPoint(g.pose(), [20, 10, 5]), [1020 + x, 510 - x, 5])).toBeLessThan(1e-2)
      expect(apart(g.pose(), FAR)).toBeLessThan(0.01)
    }
  })

  it('moves a slider only along its axis', async () => {
    const g = gesture({ mates: [mate('sliding', 'side')], poses: { ground: FAR, p1: FAR }, pivot: [40, 10, 0] })
    for (const x of [5, 50, 200]) {
      await g.slide([x, 30, 0])
      const hub = worldPoint(g.pose(), [0, 0, 0])
      // Off the axis is the mate's to hold; along it is the soft request's.
      expect(Math.hypot(hub[1] - 500, hub[2])).toBeLessThan(1e-3)
      expect(Math.abs(hub[0] - 1000 - x)).toBeLessThan(0.05)
    }
  })

  // The refusal of a held part must not leak: 1e-4 is what the commit reads as
  // unmoved (partManipulation), so more would dirty the doc on release.
  it('holds a fixed part at its seed for 20 targets', async () => {
    const g = gesture({ mates: [mate('fixed')], poses: { ground: identity(), p1: identity() }, pivot: [20, 10, 5] })
    for (let i = 1; i <= 20; i++) {
      await g.slide([i, 0, 0])
      for (const k of ['tx', 'ty', 'tz', 'qx', 'qy', 'qz', 'qw'] as const) {
        expect(Math.abs(g.pose()[k] - identity()[k])).toBeLessThanOrEqual(1e-4)
      }
    }
  })
})

// A slide the mates refuse used to leave them bent by a share of the distance:
// past the row mark's tolerance from a few millimetres, so a red dot was drawn.
describeReal('an arrow never bends the mates', () => {
  const poses = { ground: FAR, p1: FAR }

  it.each(['fixed', 'rotating', 'sliding', 'spherical', 'sliding_rotating'] as const)(
    'holds a %s mate however far the arrow goes', async (kind) => {
      const g = gesture({ mates: [mate(kind)], poses, pivot: [30, 0, 0] })
      for (const d of [1, 10, 100, 1000]) {
        const res = await g.slide([d, d, d])
        expect(res.status.mates.m1.residual).toBeLessThan(MATE_RESIDUAL_TOL / 100)
      }
    })

  it('still slides a slider the whole way along its axis', async () => {
    const g = gesture({ mates: [mate('sliding')], poses, pivot: [30, 0, 0] })
    for (const d of [1, 10, 100, 1000]) {
      await g.slide([d, d, d])
      expect(Math.abs(g.pose().tz - d)).toBeLessThan(Math.max(0.01, d * 1e-3))
    }
  })
})

describeReal('the request around the solve', () => {
  it('reports the authored mates only, and nothing broken by a refused drag', async () => {
    const g = gesture({ mates: [mate('fixed')], poses: { ground: FAR, p1: FAR }, pivot: [40, 0, 0] })
    const { res } = await g.turn(X, 90)
    expect(Object.keys(res.status.mates)).toEqual(['m1'])
    expect(res.status.mates.m1.error).toBeUndefined()
    expect(res.status.mates.m1.residual).toBeLessThan(1e-3)
  })

  it('leaves the dropped pose alone when the mates are solved on their own', async () => {
    const mates = [mate('rotating')]
    const g = gesture({ mates, poses: { ground: FAR, p1: FAR }, pivot: [40, 0, 0] })
    await g.turn(OBLIQUE, 70)
    const dropped = g.pose()
    const parts = [
      { handle: 'ground', doc_id: 'doc', transform: FAR, fixed: true },
      { handle: 'p1', doc_id: 'doc', transform: dropped },
    ]
    const res = await solveAssembly(parts, { doc: '1' }, mates, relay, solveFull!)
    expect(distance(worldPoint(res.transforms.p1, [40, 0, 0]), worldPoint(dropped, [40, 0, 0]))).toBeLessThan(1e-3)
  })

  it('aims in the world when the assembly frame is already a mate reference', async () => {
    const mates: MateSpec[] = [{
      id: 'm1', kind: 'spherical',
      ref_a: { part: '__assembly', anchor: ASSEMBLY_ORIGIN_ID }, ref_b: { part: 'p1', anchor: 'hub' },
    }]
    const g = gesture({ mates, poses: { p1: identity() }, pivot: [40, 0, 0] })
    const { target } = await g.turn(OBLIQUE, 50)
    expect(apart(g.pose(), target)).toBeLessThan(0.1)
    expect(distance(worldPoint(g.pose(), [0, 0, 0]), [0, 0, 0])).toBeLessThan(1e-3)
  })

  it('stays off the solver when the grabbed part is not in the assembly', async () => {
    const solve = vi.fn(solveLive!)
    const parts = [{ handle: 'p2', doc_id: 'doc', transform: FAR }]
    await solveAssembly(parts, { doc: '1' }, [], relay, solve, undefined, {
      handle: 'p1', kind: 'turn', pivot: [0, 0, 0], target: identity(), current: {},
    })
    expect(solve).not.toHaveBeenCalled()
  })
})

// A part nothing grounds has company the mates bind it to. Moved alone, it was
// pulled halfway back to that company and off its pivot; welded to a part on a
// hinge it only crept, a little per tick.
describeReal('a part with companions', () => {
  const beside = makeTransform([1200, 500, 0], [0, 0, 0, 1])
  const link = (id: string, kind: MateSpec['kind'], a: string, b: string, x = 0): MateSpec => ({
    id, kind, ref_a: { part: a, anchor: 'hub' }, ref_b: { part: b, anchor: 'hub' },
    ...(x !== 0 && { offset: { x, y: 0, z: 0 } }),
  })
  const pivot: Vec3 = [40, 10, 5]

  it.each([[90], [10, 20, 30, 40, 50, 60, 70, 80, 90], [90, 90, 90]])(
    'turns a free welded pair as one body about the pivot (%#)', async (...ticks) => {
      const g = gesture({ mates: [link('w', 'fixed', 'p1', 'p2', 200)], poses: { p1: FAR, p2: beside }, pivot })
      for (const deg of ticks) {
        const { target } = await g.turn(OBLIQUE, deg)
        expect(distance(worldPoint(g.pose(), pivot), g.world)).toBeLessThan(1e-2)
        expect(apart(g.pose(), target)).toBeLessThan(0.05)
      }
      const { p1, p2 } = g.all()
      expect(distance(worldPoint(p1, [200, 0, 0]), worldPoint(p2, [0, 0, 0]))).toBeLessThan(1e-2)
    })

  it('slides a free welded pair without tilting it', async () => {
    const g = gesture({ mates: [link('w', 'fixed', 'p1', 'p2', 200)], poses: { p1: FAR, p2: beside }, pivot })
    await g.slide([0, 300, 0])
    expect(apart(g.pose(), FAR)).toBeLessThan(0.05)
    expect(g.all().p2.ty).toBeCloseTo(800, 1)
  })

  it.each([[90], [10, 20, 30, 40, 50, 60, 70, 80, 90], [90, 90, 90]])(
    'swings a part welded to a hinged one all the way (%#)', async (...ticks) => {
      const g = gesture({
        mates: [link('h', 'rotating', 'ground', 'p2'), link('w', 'fixed', 'p2', 'p1', 200)],
        poses: { ground: FAR, p2: FAR, p1: beside }, pivot,
      })
      for (const deg of ticks) {
        await g.turn(Z, deg)
        expect(spinZ(g.pose(), deg)).toBeCloseTo(deg, 1)
      }
      expect(distance(worldPoint(g.pose(), [0, 0, 0]), [1000, 700, 0])).toBeLessThan(0.05)
    })

  it('turns a wheel, and the cap welded to it, without turning the free car', async () => {
    const g = gesture({
      mates: [link('h', 'rotating', 'car', 'p1'), link('w', 'fixed', 'p1', 'cap', 200)],
      poses: { car: FAR, p1: FAR, cap: beside }, pivot,
    })
    for (const deg of SWEEP) {
      await g.turn(Z, deg)
      expect(spinZ(g.pose(), deg)).toBeCloseTo(deg, 1)
      expect(g.all().car).toEqual(FAR)
      expect(apart(g.all().cap, g.pose())).toBeLessThan(0.01)
    }
  })

  // The release bakes only what a solve reports as moved. A companion that an
  // earlier tick carried is held still by a later one and must stay reported.
  it('keeps reporting a carried companion as moved on a tick that pins it', async () => {
    const g = gesture({ mates: [link('h', 'rotating', 'p2', 'p1')], poses: { p2: FAR, p1: FAR }, pivot })
    const carried = await g.turn(X, 30)
    expect(carried.res.movedParts).toContain('p2')
    const pinned = await g.turn(X, 30)
    expect(pinned.res.movedParts).toContain('p2')
  })

  it('leaves a chain welded to a slider standing through a whole refused turn', async () => {
    const slide: MateSpec = { id: 's', kind: 'sliding', ref_a: { part: 'ground', anchor: 'side' }, ref_b: { part: 'p2', anchor: 'side' } }
    const g = gesture({
      mates: [slide, link('w', 'fixed', 'p2', 'p1', 200)], poses: { ground: FAR, p2: FAR, p1: beside }, pivot,
    })
    for (const deg of SWEEP) {
      await g.turn(OBLIQUE, deg)
      expect(apart(g.pose(), beside)).toBeLessThan(0.01)
      expect(distance(worldPoint(g.pose(), pivot), g.world)).toBeLessThan(1e-2)
    }
  })

  // Two mates that disagree leave a residual from every start. The drag must
  // neither freeze on it nor use it as leave to break them further.
  it('still follows on an assembly whose mates conflict', async () => {
    const g = gesture({
      mates: [link('a', 'rotating', 'ground', 'p1'), link('b', 'rotating', 'ground', 'p1', 4)],
      poses: { ground: FAR, p1: FAR }, pivot: [40, 0, 0],
    })
    for (const deg of [15, 30, 45, 60, 75, 90]) {
      await g.turn(Z, deg)
      expect(spinZ(g.pose(), deg)).toBeCloseTo(deg, 0)
      expect(distance(worldPoint(g.pose(), [0, 0, 0]), [1000, 500, 0])).toBeLessThan(5)
    }
  })

  it('keeps a crank welded to a hinged wheel in gear with its partner', async () => {
    const g = gesture({
      mates: [
        link('h1', 'rotating', 'ground', 'q'), link('w', 'fixed', 'q', 'p1', 200),
        link('h2', 'rotating', 'ground', 'p2'), { ...link('g', 'copy_rotation', 'p1', 'p2'), ratio: 2 },
      ],
      poses: { ground: FAR, q: FAR, p1: beside, p2: FAR }, pivot,
    })
    for (const deg of [15, 30, 45, 60, 90, 120, 150]) {
      await g.turn(Z, deg)
      expect(spinZ(g.pose(), deg)).toBeCloseTo(deg, 0)
      expect(Math.abs(spinZ(g.all().p2, 2 * deg) - 2 * spinZ(g.pose(), deg))).toBeLessThan(0.1)
    }
  })

  it('leaves the car standing though two of its other mates conflict', async () => {
    const g = gesture({
      mates: [
        link('h', 'rotating', 'car', 'p1'),
        link('c1', 'fixed', 'car', 'cap', 200), link('c2', 'fixed', 'car', 'cap', 204),
      ],
      poses: { car: FAR, p1: FAR, cap: makeTransform([1202, 500, 0], [0, 0, 0, 1]) }, pivot,
    })
    await g.turn(Z, 90)
    expect(spinZ(g.pose(), 90)).toBeCloseTo(90, 0)
    expect(apart(g.all().car, FAR)).toBeLessThan(0.01)
  })

  // A weld and a ball that split a length against a turn: how they split must not
  // depend on the pivot or on what an attempt pins, or the attempts cannot be compared.
  it('leaves the car standing though a weld and a ball on it conflict', async () => {
    const mates = [
      { ...link('h', 'rotating', 'car', 'p1'), ref_a: { part: 'car', anchor: 'x100' }, ref_b: { part: 'p1', anchor: 'x100' } },
      { ...link('c1', 'fixed', 'car', 'cap'), offset: { x: 0, y: 0, z: 4 } },
      { ...link('c2', 'spherical', 'car', 'cap'), ref_a: { part: 'car', anchor: 'x30' }, ref_b: { part: 'cap', anchor: 'x30' } },
    ]
    const parts = ['car', 'p1', 'cap'].map(handle => ({ handle, doc_id: 'doc', transform: FAR }))
    const rest = (await solveAssembly(parts, { doc: '1' }, mates, relay, solveFull!)).transforms
    const g = gesture({ mates, poses: { car: rest.car, p1: rest.p1, cap: rest.cap }, pivot: [100, 0, 0] })
    // The conflict tilts the car a little, and the hinge with it.
    const hinge = rotateVector(quat(rest.car), Z)
    for (const deg of [30, 60, 90]) {
      const { target } = await g.turn(hinge, deg)
      expect(apart(g.pose(), target)).toBeLessThan(0.05)
      expect(apart(g.all().car, rest.car)).toBeLessThan(0.01)
      expect(apart(g.all().cap, rest.cap)).toBeLessThan(0.01)
    }
  })

  it('reports only what moved, whatever dust a settled pose carries', async () => {
    const dusty = { ...beside, tx: beside.tx + 1e-10 }
    const parts = [{ handle: 'p1', doc_id: 'doc', transform: FAR }, { handle: 'p2', doc_id: 'doc', transform: beside }]
    const res = await solveAssembly(parts, { doc: '1' }, [], relay, solveLive!, undefined, {
      handle: 'p1', kind: 'turn', pivot, target: rotateTransformAboutPoint(FAR, Z, 1, worldPoint(FAR, pivot)),
      current: { p1: FAR, p2: dusty },
    })
    expect(res.movedParts).toEqual(['p1'])
  })

  it('turns a free pair at a plane distance as one body', async () => {
    const mates: MateSpec[] = [{ ...link('d', 'parallel_plane_distance', 'p1', 'p2'), offset: 200 }]
    const above = makeTransform([1000, 500, 200], [0, 0, 0, 1])
    const g = gesture({ mates, poses: { p1: FAR, p2: above }, pivot })
    const { target } = await g.turn(OBLIQUE, 90)
    expect(apart(g.pose(), target)).toBeLessThan(0.05)
    expect(distance(worldPoint(g.pose(), pivot), g.world)).toBeLessThan(1e-2)
  })

  // A closed loop has two ways to assemble. Carrying its links must not hop
  // between them while the crank goes round.
  it('drives a four-bar linkage without a jump', async () => {
    const at = (x: number, y: number, deg = 0) => makeTransform([x, y, 0], [0, 0, Math.sin(deg * DEG / 2), Math.cos(deg * DEG / 2)])
    const pin = (part: string, x: number) => ({ part, anchor: `x${x}` })
    // Crank 30, coupler 100 and rocker 80 over a base of 90 (Grashof), closed at crank 90 degrees.
    const close = (r: number) => {
      const d = Math.hypot(90, r)
      const along = (100 * 100 - 80 * 80 + d * d) / (2 * d)
      const up = Math.sqrt(100 * 100 - along * along)
      const u = [90 / d, -r / d]
      return [along * u[0] - up * u[1], r + along * u[1] + up * u[0]]
    }
    const [jx, jy] = close(30)
    const deg = (x: number, y: number) => Math.atan2(y, x) / DEG
    const poses = {
      ground: identity(), p1: at(0, 0, 90), coupler: at(0, 30, deg(jx, jy - 30)), rocker: at(90, 0, deg(jx - 90, jy)),
    }
    const hinge = (id: string, a: MateSpec['ref_a'], b: MateSpec['ref_b']): MateSpec => ({ id, kind: 'rotating', ref_a: a, ref_b: b })
    const g = gesture({
      mates: [
        hinge('a', pin('ground', 0), pin('p1', 0)), hinge('b', pin('p1', 30), pin('coupler', 0)),
        hinge('c', pin('coupler', 100), pin('rocker', 80)), hinge('d', pin('ground', 90), pin('rocker', 0)),
      ],
      poses, pivot: [15, 0, 0],
    })
    let last = g.all().rocker
    for (let turn = 10; turn <= 360; turn += 10) {
      await g.turn(Z, turn)
      expect(Math.abs(spinZ(g.pose(), 90 + turn) - 90 - turn)).toBeLessThan(1)
      expect(apart(g.all().rocker, last)).toBeLessThan(15)
      last = g.all().rocker
    }
    expect(apart(last, poses.rocker)).toBeLessThan(1)
  })
})
