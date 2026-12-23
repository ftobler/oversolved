// The drag objective: capture, the soft row, and the solve through it.
//
// The pure parts (captureGrabPoint, grabRecord) run with no solver. The
// behaviour tests run the REAL mate solver, the same harness solveAssemblyReal
// uses, and skip when `mate-solver/pkg-node` has not been built. They pin the
// user-visible promises:
//   A. rigid, no stretch  -- an unreachable cursor returns the constrained pose
//   B. grab-point drag     -- a free part translates its grab point to the cursor,
//                             a revolute part turns its grab point toward it (a
//                             moment, not just translation)
//   C. never bent          -- the mates hold exactly however far off the cursor is

import { describe, it, expect, beforeEach } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { captureGrabPoint, grabRecord } from '../assemblyDrag'
import { DRAG_WEIGHT } from '../dragRows'
import { identity } from '@/__tests__/fixtures'
import { bundleCachePut, resetBundleDbConnection } from '../bundleCache'
import { loadPkgNodeExport, PKG_MATE } from '../../wasm-kernel/loadPkgNode'
import { BUNDLE_SCHEMA, type PartBundle, type Anchor } from '../partBundle'
import { solveAssembly, type MateSpec } from '../solveAssembly'
import type { Transform3D } from '../../types/cad'
import { mateKindCode } from '../../utils/mateKinds'
import { MATE_RESIDUAL_TOL } from '../../utils/core/assemblyStatus'
import type { MateSolveBytes } from '../../wasm-kernel/wasmTypes'
import type { RelayService } from '../worker/solverProtocol'
import { ASSEMBLY_ORIGIN_ID, ASSEMBLY_RIGHT_ID } from '../../utils/assemblyBuiltins'
import { makeTransform, rotateVector, quatFromAxisAngle, type Vec3 } from '../../utils/transform3d'

const solveMate = loadPkgNodeExport<(input: Uint8Array) => Uint8Array>('solve_mate_bytes', PKG_MATE)
const solveLive = loadPkgNodeExport<MateSolveBytes>('solve_mate_bytes_live', PKG_MATE)
const describeReal = solveMate && solveLive ? describe : describe.skip

/** Apply a rigid transform to a point, the world position of a local grab. */
function worldPoint(t: Transform3D, p: Vec3): Vec3 {
  const r = rotateVector([t.qx, t.qy, t.qz, t.qw], p)
  return [r[0] + t.tx, r[1] + t.ty, r[2] + t.tz]
}

/** A one-body part whose single anchor sits at the local origin along `axis`. */
function anchoredBundle(doc_id: string, axis: Vec3): PartBundle {
  const anchor: Anchor = {
    kind: 'circle', point: [0, 0, 0], axis, geom_hash: 'h', created_by: 'feat1',
  }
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
    anchors: { hub: anchor },
  }
}

const relay: RelayService = {
  requestPartDoc: async () => ({ kind: 'part', features: [] }),
  requestBuildBundle: async () => { throw new Error('should not build: bundles are pre-cached') },
}

const revs = { 'doc-free': '1', 'doc-slide': '1', 'doc-crank': '1' }

type Parts = Parameters<typeof solveAssembly>[0]

/** One live tick with `handle` grabbed at `localGrab` and pulled to `target`.
 *  `current` is where the parts stand; left out, they stand at their seeds. */
const grab = (
  parts: Parts, mates: MateSpec[], localGrab: Vec3, target: Vec3, handle = 'p1',
  current: Record<string, Transform3D> = {},
) =>
  solveAssembly(parts, revs, mates, relay, solveLive!, undefined, { handle, kind: 'grab', localGrab, target, current })

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  resetBundleDbConnection()
  await bundleCachePut(anchoredBundle('doc-free', [0, 0, 1]))
  await bundleCachePut(anchoredBundle('doc-slide', [1, 0, 0]))
  await bundleCachePut(anchoredBundle('doc-crank', [0, 0, 1]))
})

describe('captureGrabPoint', () => {
  it('is the identity map when the part sits at the origin', () => {
    expect(captureGrabPoint([3, 4, 5], identity())).toEqual([3, 4, 5])
  })

  it('undoes the part pose so the grab is expressed in the part frame', () => {
    // Part rotated 90 deg about Z then shifted: a world grab of (1,0,0) came from
    // a local point that, re-posed, lands back on the world grab.
    const q = quatFromAxisAngle([0, 0, 1], Math.PI / 2)
    const pose = makeTransform([2, 3, 0], q)
    const local = captureGrabPoint([1, 0, 0], pose)
    // Re-posing the captured local point must return the original world grab.
    expect(worldPoint(pose, local)[0]).toBeCloseTo(1, 9)
    expect(worldPoint(pose, local)[1]).toBeCloseTo(0, 9)
  })
})

describe('grabRecord', () => {
  it('is a soft point coincidence between the world target and the grab point', () => {
    const row = grabRecord({ part: 3, frame: 7, localGrab: [1, 2, 3], target: [4, 5, 6] })
    expect(row.kindCode).toBe(mateKindCode('spherical'))
    // The frame body is pinned at identity, so its point is world space.
    expect(row).toMatchObject({ bodyA: 7, pointA: [4, 5, 6], bodyB: 3, pointB: [1, 2, 3] })
    // The soft weight is what makes it yield to the real mates.
    expect(row.weight).toBe(DRAG_WEIGHT)
  })
})

describeReal('a body grab through the real mate solver', () => {
  // Change B (translation): a FREE part grabbed off its origin must translate so
  // the grabbed POINT lands under the cursor, and it must get there by sliding,
  // not by rotating (translation is the default priority).
  it('translates a free part so its grab point reaches the cursor', async () => {
    const parts = [{ handle: 'p1', doc_id: 'doc-free', transform: identity() }]
    const localGrab: Vec3 = [0, 3, 0]  // off the origin
    const target: Vec3 = [5, 8, 0]

    const res = await grab(parts, [], localGrab, target)

    const t = res.transforms['p1']
    const grabbed = worldPoint(t, localGrab)
    expect(grabbed[0]).toBeCloseTo(5, 1)
    expect(grabbed[1]).toBeCloseTo(8, 1)
    // Reached by translation, not a turn: the quaternion stays near identity.
    expect(t.qw).toBeGreaterThan(0.98)
  })

  // Change B (translation) at a realistic lever: a part grabbed far from its
  // own origin must still slide. The solver prices a spin by the lever the grab
  // point swings, so a 120 mm lever does not turn the part on a 40 mm drag
  // (before that price it turned ~96% of the gap).
  it('translates a free part grabbed far from its origin', async () => {
    const parts = [{ handle: 'p1', doc_id: 'doc-free', transform: identity() }]
    const localGrab: Vec3 = [0, 120, 0]
    const target: Vec3 = [40, 120, 0]

    const res = await grab(parts, [], localGrab, target)

    const t = res.transforms['p1']
    const grabbed = worldPoint(t, localGrab)
    expect(grabbed[0]).toBeCloseTo(40, 1)
    expect(grabbed[1]).toBeCloseTo(120, 1)
    // The part's own origin slid with the grab point: a solve that reached the
    // cursor by swinging the body round its origin would leave tx near 0.
    expect(t.tx).toBeCloseTo(40, 0)
    expect(t.qw).toBeGreaterThan(0.999)
  })

  // Change A (rigid, no stretch): a part on a slider dragged OFF its axis cannot
  // put the grab point at the cursor. The solved pose is the nearest the slider
  // allows, and crucially NOT the raw cursor -- the part never detaches.
  it('holds a slider part on its axis instead of stretching to the cursor', async () => {
    const parts = [{ handle: 'p1', doc_id: 'doc-slide', transform: identity() }]
    // Slider along world X: the part's hub axis (+X) welded parallel to the
    // assembly Right plane's normal (+X), pinned through the origin.
    const mates: MateSpec[] = [{
      id: 'm1', kind: 'sliding',
      ref_a: { part: '__assembly', anchor: ASSEMBLY_RIGHT_ID },
      ref_b: { part: 'p1', anchor: 'hub' },
    }]
    const localGrab: Vec3 = [0, 2, 0]  // rides 2 above the slide axis
    const target: Vec3 = [5, 8, 0]     // 8 in Y is unreachable on an X slider

    const res = await grab(parts, mates, localGrab, target)

    const t = res.transforms['p1']
    const grabbed = worldPoint(t, localGrab)
    // X slides toward the cursor; Y stays on the slider. The soft drag mate is
    // outvoted on the unreachable Y, which is the whole point -- the part never
    // detaches to chase the raw cursor, it settles on the axis the constraint
    // allows.
    expect(grabbed[0]).toBeGreaterThan(2)
    // The slider holds to the user's tolerance, not the old 1 mm slack: the
    // grab point rides 2 above the axis, exactly.
    expect(Math.abs(grabbed[1] - 2)).toBeLessThanOrEqual(1e-4)
    expect(Math.abs(grabbed[1] - 8)).toBeGreaterThan(4)  // never the raw target
    // And the roll about Z did not drift (the broken solve turned ~75 deg): the
    // sliding mate pins all three rotational DOF.
    const rollZ = 2 * Math.atan2(t.qz, t.qw)
    expect(Math.abs(rollZ)).toBeLessThanOrEqual(1e-4)
  })

  // Drop fidelity: with the drag objective removed, re-solving from the dropped
  // pose must be a no-op. Before the weighting the part jumped 2.59 mm and 75
  // deg at pointer-up, because the soft objective and the real mates traded at
  // equal weight.
  it('the committed pose equals the dropped pose within 1e-4', async () => {
    const parts = [{ handle: 'p1', doc_id: 'doc-slide', transform: identity() }]
    const mates: MateSpec[] = [{
      id: 'm1', kind: 'sliding',
      ref_a: { part: '__assembly', anchor: ASSEMBLY_RIGHT_ID },
      ref_b: { part: 'p1', anchor: 'hub' },
    }]
    const localGrab: Vec3 = [0, 2, 0]
    const target: Vec3 = [5, 8, 0]

    const dragRes = await grab(parts, mates, localGrab, target)
    const dropped = dragRes.transforms['p1']

    // The commit path bakes the dropped pose into the seed, then cold-solves the
    // real mates alone. That solve must not move the part.
    const bakedParts = [{ ...parts[0], transform: dropped }]
    const commitRes = await solveAssembly(bakedParts, revs, mates, relay, solveMate!)
    const committed = commitRes.transforms['p1']

    for (const k of ['tx', 'ty', 'tz', 'qx', 'qy', 'qz', 'qw'] as const) {
      expect(Math.abs(committed[k] - dropped[k])).toBeLessThanOrEqual(1e-4)
    }
  })

  // Pulled from the drag's first pose, a crank half a turn round has no slope to
  // follow: it stood still for a tick and then jumped 175 degrees.
  it('turns a crank a full circle without a jump, and a gear reads the whole turn', async () => {
    const parts = ['p0', 'p1', 'p2'].map(handle => ({ handle, doc_id: 'doc-crank', transform: identity(), fixed: handle === 'p0' }))
    const hinge = (id: string, part: string): MateSpec => ({
      id, kind: 'rotating', ref_a: { part: 'p0', anchor: 'hub' }, ref_b: { part, anchor: 'hub' },
    })
    const mates: MateSpec[] = [hinge('m1', 'p1'), hinge('m2', 'p2'), {
      id: 'm3', kind: 'copy_rotation', ratio: 1,
      ref_a: { part: 'p1', anchor: 'hub' }, ref_b: { part: 'p2', anchor: 'hub' },
    }]
    const STEPS = 36
    const step = 2 * Math.PI / STEPS
    const turnOf = (t: Transform3D) => 2 * Math.atan2(t.qz, t.qw)
    const between = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a))
    let current: Record<string, Transform3D> = {}
    let last = { p1: 0, p2: 0 }
    for (let k = 1; k <= STEPS; k++) {
      const target: Vec3 = [8 * Math.cos(k * step), 8 * Math.sin(k * step), 0]
      const res = await grab(parts, mates, [8, 0, 0], target, 'p1', current)
      current = res.transforms
      const now = { p1: turnOf(current.p1), p2: turnOf(current.p2) }
      expect(between(last.p1, now.p1), `crank at step ${k}`).toBeCloseTo(step, 2)
      expect(Math.abs(between(last.p2, now.p2)), `gear at step ${k}`).toBeCloseTo(step, 2)
      expect(res.status!.residualNorm).toBeLessThan(MATE_RESIDUAL_TOL)
      last = now
    }
  })

  describe('on a slider-crank', () => {
    const known = { ...revs, 'doc-crankarm': '1', 'doc-rod': '1', 'doc-rail': '1' }
    const link = (doc: string, length: number) => {
      const bundle = anchoredBundle(doc, [0, 0, 1])
      bundle.anchors.tip = { ...bundle.anchors.hub, point: [length, 0, 0] }
      return bundle
    }
    const about = (angle: number) => quatFromAxisAngle([0, 0, 1], angle)
    const joint = (id: string, kind: MateSpec['kind'], a: [string, string], b: [string, string]): MateSpec => ({
      id, kind, ref_a: { part: a[0], anchor: a[1] }, ref_b: { part: b[0], anchor: b[1] },
    })
    const mates = [
      joint('m1', 'rotating', ['g', 'hub'], ['a', 'hub']),
      joint('m2', 'rotating', ['a', 'tip'], ['b', 'hub']),
      joint('m3', 'rotating', ['b', 'tip'], ['s', 'hub']),
      joint('m4', 'sliding', ['g', 'rail'], ['s', 'rail']),
    ]

    // The crank (50 long) at `angle` on a rod of `rod`, and a hand to pull with.
    const build = async (rod: number, angle: number) => {
      const rail = anchoredBundle('doc-rail', [0, 0, 1])
      rail.anchors.rail = { ...rail.anchors.hub, axis: [1, 0, 0] }
      for (const bundle of [link('doc-crankarm', 50), link('doc-rod', rod), rail]) await bundleCachePut(bundle)
      const lean = Math.asin(50 * Math.sin(angle) / rod)
      const parts = [
        { handle: 'g', doc_id: 'doc-rail', transform: identity(), fixed: true },
        { handle: 'a', doc_id: 'doc-crankarm', transform: makeTransform([0, 0, 0], about(angle)) },
        { handle: 'b', doc_id: 'doc-rod', transform: makeTransform([50 * Math.cos(angle), 50 * Math.sin(angle), 0], about(-lean)) },
        { handle: 's', doc_id: 'doc-rail', transform: makeTransform([50 * Math.cos(angle) + rod * Math.cos(lean), 0, 0], [0, 0, 0, 1]) },
        // No mate ties it to the rest, so no drag of theirs may touch it.
        { handle: 'z', doc_id: 'doc-rail', transform: makeTransform([0, 300, 0], [0, 0, 0, 1]) },
      ]
      let current: Record<string, Transform3D> = {}
      return {
        pull: async (handle: string, localGrab: Vec3, target: Vec3) => {
          const res = await solveAssembly(parts, known, mates, relay, solveLive!, undefined, {
            handle, kind: 'grab', localGrab, target, current,
          })
          current = res.transforms
          expect(res.status!.residualNorm).toBeLessThan(MATE_RESIDUAL_TOL)
          expect(res.movedParts).not.toContain('z')
          expect(current.z).toEqual(makeTransform([0, 300, 0], [0, 0, 0, 1]))
          return current
        },
        // As a pointer-up does: the poses become the document's.
        release: () => {
          for (const part of parts) part.transform = current[part.handle]
          current = {}
        },
      }
    }

    it.each([[120, 50], [120, 70], [50.5, 50]])('turns the crank the whole way round, rod %s, pointer at %s', async (rod, radius) => {
      const hand = await build(rod, Math.PI / 4)
      const deg = Math.PI / 180
      for (let at = 45; at >= -675; at -= 15) {
        const { a } = await hand.pull('a', [50, 0, 0], [radius * Math.cos(at * deg), radius * Math.sin(at * deg), 0])
        const off = 2 * Math.atan2(a.qz, a.qw) - at * deg
        expect(Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) / deg, `crank at ${at}`).toBeLessThan(3)
      }
    })

    // At full stretch the slider has no slope to leave by.
    it('brings the slider back after a pull past its stroke', async () => {
      const hand = await build(50, Math.PI / 6)
      const slide = async (x: number) => (await hand.pull('s', [0, 0, 0], [x, 0, 0])).s.tx
      for (const x of [90, 95, 99, 101, 105]) await slide(x)
      expect(await slide(90)).toBeCloseTo(90, 0)
      expect(await slide(60)).toBeCloseTo(60, 0)
    })

    it.each([[45, 1], [-45, 1], [30, 1], [-30, 1], [-45, 5], [-30, 5]])('brings a crank folded at %s back on its side in steps of %s', async (fold, step) => {
      const hand = await build(50, fold * Math.PI / 180)
      const from = Math.round(100 * Math.cos(fold * Math.PI / 180))
      const crank = async (x: number) => {
        const { a } = await hand.pull('s', [0, 0, 0], [x, 0, 0])
        return 2 * Math.atan2(a.qz, a.qw) * Math.sign(fold)
      }
      for (let x = from; x <= 110; x += step) await crank(x)
      for (let x = 110; x > from; x -= step) {
        const angle = await crank(x)
        if (x < 95) expect(angle, `slider at ${x}`).toBeGreaterThan(0.2)
      }
    })

    it('takes the slider off full stretch in a new drag', async () => {
      const hand = await build(50, Math.PI / 6)
      const slide = async (x: number) => (await hand.pull('s', [0, 0, 0], [x, 0, 0])).s.tx
      for (const x of [90, 95, 99, 101, 105, 105, 105]) await slide(x)
      hand.release()
      for (const x of [99, 90, 80]) await slide(x)
      expect(await slide(60)).toBeCloseTo(60, 0)
    })
  })

  // Both folds of the arm reach the pointer; the document's pose may lead to either.
  it('keeps the fold of a two-link arm while its tip goes round', async () => {
    const link = anchoredBundle('doc-link', [0, 0, 1])
    link.anchors.tip = { ...link.anchors.hub, point: [10, 0, 0] }
    await bundleCachePut(link)
    const about = (angle: number) => quatFromAxisAngle([0, 0, 1], angle)
    const parts = [
      { handle: 'g', doc_id: 'doc-crank', transform: identity(), fixed: true },
      { handle: 'a', doc_id: 'doc-link', transform: makeTransform([0, 0, 0], about(-0.6)) },
      { handle: 'b', doc_id: 'doc-link', transform: makeTransform([10 * Math.cos(0.6), -10 * Math.sin(0.6), 0], about(0.6)) },
    ]
    const hinge = (id: string, part: string, anchor: string, on: string): MateSpec => ({
      id, kind: 'rotating', ref_a: { part, anchor }, ref_b: { part: on, anchor: 'hub' },
    })
    const mates = [hinge('m1', 'g', 'hub', 'a'), hinge('m2', 'a', 'tip', 'b')]
    const reach = 20 * Math.cos(0.6)
    let current: Record<string, Transform3D> = {}
    for (let k = 1; k <= 72; k++) {
      const a = k * Math.PI / 36
      const res = await solveAssembly(parts, { ...revs, 'doc-link': '1' }, mates, relay, solveLive!, undefined, {
        handle: 'b', kind: 'grab', localGrab: [10, 0, 0], target: [reach * Math.cos(a), reach * Math.sin(a), 0], current,
      })
      current = res.transforms
      for (const [handle, lean] of [['a', -0.6], ['b', 0.6]] as const) {
        const off = 2 * Math.atan2(current[handle].qz, current[handle].qw) - a - lean
        expect(Math.abs(Math.atan2(Math.sin(off), Math.cos(off))), `${handle} at step ${k}`).toBeLessThan(0.1)
      }
    }
  })

  it.each([1, 2, 3, 0.5])('keeps a gear pair of ratio %s with the pointer for two full turns', async (ratio) => {
    const parts = ['p0', 'p1', 'p2'].map(handle => ({ handle, doc_id: 'doc-crank', transform: identity(), fixed: handle === 'p0' }))
    const hinge = (id: string, part: string): MateSpec => ({
      id, kind: 'rotating', ref_a: { part: 'p0', anchor: 'hub' }, ref_b: { part, anchor: 'hub' },
    })
    const mates: MateSpec[] = [hinge('m1', 'p1'), hinge('m2', 'p2'), {
      id: 'm3', kind: 'copy_rotation', ratio,
      ref_a: { part: 'p1', anchor: 'hub' }, ref_b: { part: 'p2', anchor: 'hub' },
    }]
    let current: Record<string, Transform3D> = {}
    let lagging = 0
    for (let k = 1; k <= 72; k++) {
      const a = k * Math.PI / 18
      const res = await grab(parts, mates, [8, 0, 0], [8 * Math.cos(a), 8 * Math.sin(a), 0], 'p2', current)
      current = res.transforms
      const off = 2 * Math.atan2(current.p2.qz, current.p2.qw) - a
      if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) > 0.05) lagging++
    }
    // A tick exactly opposite the document's pose may stand still, once a turn.
    expect(lagging).toBeLessThanOrEqual(2)
  })

  // Change B (moment): a revolute part (pinned pivot, free spin about Z) grabbed
  // at its rim and dragged tangentially must TURN -- translation is spent, so the
  // drag injects a rotation, which is what turning a crank wheel needs.
  it('turns a revolute part when its rim is dragged tangentially', async () => {
    const parts = [{ handle: 'p1', doc_id: 'doc-crank', transform: identity() }]
    // Revolute about Z through the origin: hub point pinned, hub axis (+Z) aligned.
    const mates: MateSpec[] = [{
      id: 'm1', kind: 'rotating',
      ref_a: { part: '__assembly', anchor: ASSEMBLY_ORIGIN_ID },
      ref_b: { part: 'p1', anchor: 'hub' },
    }]
    const localGrab: Vec3 = [10, 0, 0]  // a point on the rim, radius 10
    const target: Vec3 = [7, 7, 0]      // tangential pull, ~45 deg around

    const res = await grab(parts, mates, localGrab, target)

    const t = res.transforms['p1']
    // The part turned about Z: a real angle change, not a translation.
    const angle = 2 * Math.atan2(t.qz, t.qw) * 180 / Math.PI
    expect(angle).toBeGreaterThan(20)
    // The hub stayed pinned at the origin (translation is spent, so it is a spin).
    expect(Math.hypot(t.tx, t.ty)).toBeLessThan(0.1)
    // And the grab point swung toward the cursor's bearing.
    const grabbed = worldPoint(t, localGrab)
    expect(grabbed[1]).toBeGreaterThan(3)
  })
})

// The pull is soft, so the first answer trades a little of every mate for the
// cursor, in proportion to its distance: at 10 mm that already read as a broken
// mate and drew a red dot over it. What the drag shows must sit on its mates.
describeReal('a body grab never bends the mates', () => {
  const base = makeTransform([10, 20, 5], quatFromAxisAngle([0, 0, 1], 0.3))
  const localGrab: Vec3 = [30, 0, 0]
  const ground = { handle: 'g', doc_id: 'doc-crank', transform: base, fixed: true }
  const p1 = { handle: 'p1', doc_id: 'doc-crank', transform: base }
  const mate = (kind: MateSpec['kind'], a = 'g', b = 'p1', extra: Partial<MateSpec> = {}): MateSpec => ({
    id: `${a}-${b}`, kind, ref_a: { part: a, anchor: 'hub' }, ref_b: { part: b, anchor: 'hub' }, ...extra,
  })
  const pull = (d: number): Vec3 => {
    const at = worldPoint(base, localGrab)
    return [at[0] + d, at[1] + d, at[2] + d]
  }
  const turnZ = (t: Transform3D): number => 2 * Math.atan2(t.qz, t.qw) * 180 / Math.PI
  const residuals = (res: Awaited<ReturnType<typeof grab>>) =>
    Object.values(res.status.mates).map(m => m.residual ?? NaN)

  describe.each([1, 10, 100, 1000])('with the cursor pulled %d mm along x, y and z', (d) => {
    it.each(['fixed', 'rotating', 'sliding', 'spherical'] as const)('holds a %s mate', async (kind) => {
      const res = await grab([ground, p1], [mate(kind)], localGrab, pull(d))
      expect(Object.keys(res.status.mates)).toEqual(['g-p1'])
      expect(res.status.mates['g-p1'].residual).toBeLessThan(MATE_RESIDUAL_TOL / 100)
    })

    it('leaves a welded part where it stands, and reports it unmoved', async () => {
      const res = await grab([ground, p1], [mate('fixed')], localGrab, pull(d))
      for (const k of ['tx', 'ty', 'tz', 'qx', 'qy', 'qz', 'qw'] as const) {
        expect(Math.abs(res.transforms.p1[k] - base[k])).toBeLessThan(1e-6)
      }
    })

    it('slides a slider the whole way along its axis', async () => {
      const res = await grab([ground, p1], [mate('sliding')], localGrab, pull(d))
      expect(Math.abs(res.transforms.p1.tz - base.tz - d)).toBeLessThan(Math.max(0.01, d * 1e-3))
    })

    it('turns a hinge to face the cursor', async () => {
      const res = await grab([ground, p1], [mate('rotating')], localGrab, pull(d))
      const target = pull(d)
      const wanted = Math.atan2(target[1] - base.ty, target[0] - base.tx) * 180 / Math.PI
      expect(turnZ(res.transforms.p1)).toBeCloseTo(wanted, 0)
    })
  })

  it('swings a part welded to a hinged one', async () => {
    const parts = [ground, { ...p1, handle: 'arm' }, p1]
    const res = await grab(parts, [mate('rotating', 'g', 'arm'), mate('fixed', 'arm', 'p1')], localGrab, pull(100))
    for (const r of residuals(res)) expect(r).toBeLessThan(MATE_RESIDUAL_TOL / 100)
    expect(turnZ(res.transforms.p1) - turnZ(base)).toBeGreaterThan(20)
    expect(turnZ(res.transforms.arm)).toBeCloseTo(turnZ(res.transforms.p1), 4)
  })

  // The gear reads its turns from the document's seeds. The second solve must
  // not take the first one's answer for that reference.
  it('keeps a geared pair in gear', async () => {
    const parts = [ground, p1, { ...p1, handle: 'p2' }]
    const mates = [
      mate('rotating'), mate('rotating', 'g', 'p2'),
      mate('copy_rotation', 'p1', 'p2', { ratio: 2 }),
    ]
    const res = await grab(parts, mates, localGrab, pull(20))
    for (const r of residuals(res)) expect(r).toBeLessThan(MATE_RESIDUAL_TOL / 100)
    const turned = turnZ(res.transforms.p1) - turnZ(base)
    expect(Math.abs(turned)).toBeGreaterThan(5)
    expect(turnZ(res.transforms.p2) - turnZ(base)).toBeCloseTo(2 * turned, 3)
    expect(res.movedParts).toEqual(expect.arrayContaining(['p1', 'p2']))
  })

  it('still marks mates that conflict with each other', async () => {
    const mates = [mate('fixed'), { ...mate('fixed', 'g', 'p1', { offset: { x: 4, y: 0, z: 0 } }), id: 'other' }]
    const res = await grab([ground, p1], mates, localGrab, pull(10))
    for (const r of residuals(res)) expect(r).toBeGreaterThan(1)
  })
})
