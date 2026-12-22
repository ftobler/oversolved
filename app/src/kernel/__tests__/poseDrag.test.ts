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
  anchors: { hub: anchor([0, 0, 0], Z), side: anchor([0, 0, 0], X) },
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
