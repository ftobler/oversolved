// A replay instrument for the rotation-ring gesture: the real pointer adapter
// and the real store, synthetic rays, no canvas and no timers. The user reported
// a drag that "kinda snaps but mainly frantically glitches around" inside the
// ring, so this file replays the three gestures that could produce it and
// asserts the invariant each one must hold:
//
//   circling the pivot near the ring centre  -> adjacent samples stay within a step
//   holding still on a snap band edge        -> the snap does not chatter
//   a live solve landing late and out of order -> the drawn pose follows the last landed swing
//
// The camera is an orthographic one facing -Z, written out by hand: pixels per
// world unit is a constant here, so the harness needs no THREE and no viewport.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { AssemblyDoc, PartInstance, Transform3D } from '@/types/cad'
import {
  useAssemblyStore,
  setAssemblyCallbacks,
  DEFAULT_ASSEMBLY_EDITOR_DATA,
} from '@/stores/assemblyStore'
import { createAssemblyPointerAdapter, type GizmoMode, type PointerRef } from '@/picking/assemblyPointer'
import { SNAP_STEP_DEG } from '@/utils/gizmoAngleSnap'
import { GIZMO_PIXELS, RING_RADIUS, type GizmoAxisDef, type GizmoAxisName } from '@/utils/gizmoPickGeometry'
import { drawnPose, triadTargetPose } from '@/utils/partManipulation'
import {
  IDENTITY_TRANSFORM, rotateTransformAboutPoint, transformsEqual, type Vec3,
} from '@/utils/transform3d'
import type { Ray } from '@/utils/gizmoMath'
import { applyAssemblyWire } from '@/testing/assemblyWireApply'

const DEG = Math.PI / 180
const P: PointerRef = { id: 1, button: 0 }

// The virtual canvas: 800 x 600 with its pivot in the middle, zoomed so one
// world unit is 8 px. The triad then scales one gizmo unit to GIZMO_PIXELS px,
// which is the world scale the viewport hands the drag.
const PX_PER_WORLD = 8
const PIVOT: [number, number] = [400, 300]
const GIZMO_WORLD_SCALE = GIZMO_PIXELS / PX_PER_WORLD
const RIM_WORLD = RING_RADIUS * GIZMO_WORLD_SCALE
const RIM_PX = RING_RADIUS * GIZMO_PIXELS

function project(point: Vec3): [number, number] {
  return [PIVOT[0] + point[0] * PX_PER_WORLD, PIVOT[1] - point[1] * PX_PER_WORLD]
}

// An orthographic eye at +Z looking down -Z: every ray runs parallel, so the
// pointer's pixel column is the ray's world column.
const VIEW_FORWARD: Vec3 = [0, 0, -1]

function rayAt(cursor: [number, number]): Ray {
  return {
    origin: [(cursor[0] - PIVOT[0]) / PX_PER_WORLD, (PIVOT[1] - cursor[1]) / PX_PER_WORLD, 10],
    direction: [...VIEW_FORWARD],
  }
}

function screenAt(cursor: [number, number]) {
  return { cursor, project, viewForward: VIEW_FORWARD }
}

// The ring plane 10 degrees off edge-on: its normal is 80 degrees from the view
// direction, so the rays meet the plane at a glancing angle. The ring's `u` is
// the steep in-plane direction and `v` is world +Y, which projects to the top of
// the drawn ellipse: the one clean place to grab it.
const TILT = 80 * DEG
const TILTED: GizmoAxisDef = {
  name: 'z',
  axis: [Math.sin(TILT), 0, Math.cos(TILT)],
  u: [Math.cos(TILT), 0, -Math.sin(TILT)],
  v: [0, 1, 0],
}

// A ring seen face-on: the triad's Z ring under this camera.
const FACE_ON: GizmoAxisDef = { name: 'z', axis: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] }

function instance(handle: string, extra: Partial<PartInstance> = {}): PartInstance {
  return { handle, doc_id: `doc-${handle}`, doc_rev: 1, transform: { ...IDENTITY_TRANSFORM }, ...extra }
}

function docWith(...instances: PartInstance[]): AssemblyDoc {
  return {
    kind: 'assembly',
    features: instances.map((inst, i) => ({ id: `f${i}`, kind: 'part_instance' as const, instance: inst })),
  }
}

interface RingSample {
  // The swing the part received, in radians.
  swing: number
  snapped: boolean
  snapArmed: boolean
  // Where the part is actually drawn: the baked pose carried by the drag delta.
  drawn: Transform3D
}

/**
 * A solver that answers live drag ticks the way useAssemblySolve does: it
 * captures the drag pose the tick was requested for, and a tick a newer request
 * superseded never applies. `resolve` delivers one queued result, in whatever
 * order the caller wants.
 */
function fakeSolveDriver(handle: string) {
  const pending: Array<{ seq: number; pose: Transform3D }> = []
  let seq = 0
  return {
    request() {
      const store = useAssemblyStore.getState()
      if (!store.manipulation) return
      seq += 1
      // The live triad target is the requested delta composed over the settled
      // pose, never the solved `current` the render reads.
      pending.push({ seq, pose: triadTargetPose(store.manipulation, store.settledPose(handle)) })
    },
    pending: () => pending.length,
    resolve(index = 0, { guard = true }: { guard?: boolean } = {}) {
      const [item] = pending.splice(index, 1)
      if (!item) return
      // useAssemblySolve's solveVersion guard: a tick superseded while in flight
      // drops its result instead of painting it.
      if (guard && item.seq !== seq) return
      useAssemblyStore.getState().setDragSolvedPose(item.pose)
    },
  }
}

function mountReplay(doc: AssemblyDoc, onSolve?: () => void) {
  const requestSolve = vi.fn(() => onSolve?.())
  const host = { doc }
  setAssemblyCallbacks({
    mutateDoc: (_label, mutation) => { host.doc = applyAssemblyWire(host.doc, mutation); return true },
    mutateDocSession: (_label, mutation) => { host.doc = applyAssemblyWire(host.doc, mutation); return true },
    requestSolve,
  })
  useAssemblyStore.getState().setSnapshot({ ...DEFAULT_ASSEMBLY_EDITOR_DATA, doc })
  useAssemblyStore.setState({ settlingOffsets: {} })
  const store = useAssemblyStore.getState()
  const adapter = createAssemblyPointerAdapter({
    beginPartManipulation: store.beginPartManipulation,
    beginPartDrag: store.beginPartDrag,
    setDragTarget: store.setDragTarget,
    dragPartTranslate: store.dragPartTranslate,
    rotatePartGizmo: store.rotatePartGizmo,
    endPartManipulation: store.endPartManipulation,
    cancelPartManipulation: store.cancelPartManipulation,
    selectPart: store.selectPart,
    setGizmoDrag: store.setGizmoDrag,
  })
  adapter.pointerDown(P, 0, 0)

  const grab = (def: GizmoAxisDef, cursor: [number, number]): boolean => adapter.onGizmoPointerDown(
    'p1', 'rotate' as GizmoMode, def.name as GizmoAxisName, def.axis, def.u, [0, 0, 0],
    rayAt(cursor), P, screenAt(cursor),
  )

  // The published drag is the dial's state; `drawn` is the pose the viewport
  // builds from the same store fields, so the replay sees what the user sees.
  const sample = (): RingSample => {
    const s = useAssemblyStore.getState()
    const drag = s.gizmoDrag
    if (!drag || drag.kind !== 'ring') throw new Error('no ring drag published')
    return {
      swing: drag.swing,
      snapped: drag.snapped,
      snapArmed: drag.snapArmed,
      drawn: drawnPose('p1', s.manipulation, s.transforms, s.settlingOffsets),
    }
  }

  const move = (cursor: [number, number]): RingSample => {
    adapter.onPointerMove(rayAt(cursor), GIZMO_WORLD_SCALE, screenAt(cursor))
    return sample()
  }

  return { host, requestSolve, adapter, grab, sample, move }
}

/** Cursor samples circling the pivot, starting at screen bearing 90 (the grab). */
function circle(radiusPx: number, steps: number): Array<[number, number]> {
  return Array.from({ length: steps }, (_, i) => {
    const a = Math.PI / 2 + ((i + 1) / steps) * Math.PI * 2
    return [PIVOT[0] + radiusPx * Math.cos(a), PIVOT[1] - radiusPx * Math.sin(a)]
  })
}

/** The largest swing change between two adjacent samples, in degrees. */
function maxStepDeg(samples: RingSample[]): number {
  let worst = 0
  for (let i = 1; i < samples.length; i++) {
    worst = Math.max(worst, Math.abs(samples[i].swing - samples[i - 1].swing))
  }
  return worst / DEG
}

describe('ring drag replay', () => {
  beforeEach(() => {
    useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
    useAssemblyStore.getState().cancelPartManipulation()
    useAssemblyStore.getState().selectPart(null)
    setAssemblyCallbacks(null)
  })

  // Dragging near the pivot is exactly where snapping is armed, so the reading
  // must stay well-conditioned there. On a grazing ring the plane intersection
  // travels many world units per pixel, and the arm it reports can even fall
  // outside the ring the cursor is visibly inside.
  it('circling the pivot inside a near-edge-on ring never jumps more than one step', () => {
    const { adapter, grab, move } = mountReplay(docWith(instance('p1')))
    expect(grab(TILTED, project([0, RIM_WORLD, 0]))).toBe(true)

    const samples = circle(0.3 * RIM_PX, 60).map(move)
    adapter.onPointerUp(P, 0, 0)

    expect(samples.every(s => s.snapArmed)).toBe(true)
    expect(maxStepDeg(samples)).toBeLessThanOrEqual(SNAP_STEP_DEG + 1e-9)
    // A full sweep of the cursor is a full turn of the part.
    expect(samples[samples.length - 1].swing / DEG).toBeCloseTo(360, 6)
  })

  // Without hysteresis a cursor resting on the band edge flips snapped/free on
  // every sample, and the part swings a whole 15 degree step each way. The grab
  // starts on a tick, so the release band is the one under test here.
  it('a still cursor on a snap band edge does not chatter', () => {
    const { adapter, grab, move } = mountReplay(docWith(instance('p1')))
    expect(grab(FACE_ON, project([0, RIM_WORLD, 0]))).toBe(true)

    const radiusPx = 0.3 * RIM_PX
    const edge = 4 * DEG
    const jitter = 0.7 * DEG
    const samples: RingSample[] = []
    for (let i = 0; i < 12; i++) {
      const bearing = Math.PI / 2 + edge + (i % 2 === 0 ? jitter : -jitter)
      samples.push(move([
        PIVOT[0] + radiusPx * Math.cos(bearing),
        PIVOT[1] - radiusPx * Math.sin(bearing),
      ]))
    }
    adapter.onPointerUp(P, 0, 0)

    expect(samples.every(s => s.snapped)).toBe(true)
    expect(samples.every(s => Math.abs(s.swing) < 1e-12)).toBe(true)
  })

  // The same chatter at the armed boundary: the grab itself lands on the rim, so
  // a cursor held a pixel either side of it must not flip the gate.
  it('a still cursor on the armed boundary does not chatter', () => {
    const { adapter, grab, move } = mountReplay(docWith(instance('p1')))
    expect(grab(FACE_ON, project([0, RIM_WORLD, 0]))).toBe(true)

    const bearing = Math.PI / 2 + 88 * DEG
    const at = (radiusPx: number) => move([
      PIVOT[0] + radiusPx * Math.cos(bearing),
      PIVOT[1] - radiusPx * Math.sin(bearing),
    ])
    const samples = [at(RIM_PX + 2), at(RIM_PX - 2), at(RIM_PX + 2), at(RIM_PX - 2)]
    adapter.onPointerUp(P, 0, 0)

    expect(samples.every(s => s.snapArmed)).toBe(true)
    expect(samples.every(s => s.snapped)).toBe(true)
  })

  // The drawn pose must be a function of the latest swing, never of the order in
  // which live solves happen to land: an out-of-order tick that moved the part
  // back would show as a jump of a whole snapped step.
  function twoSwingReplay() {
    const solver = fakeSolveDriver('p1')
    const replay = mountReplay(docWith(instance('p1')), () => solver.request())
    expect(replay.grab(FACE_ON, project([0, RIM_WORLD, 0]))).toBe(true)
    const armAt = (bearingDeg: number): [number, number] => {
      const arm = 0.3 * RIM_PX
      const a = bearingDeg * DEG
      return [PIVOT[0] + arm * Math.cos(a), PIVOT[1] - arm * Math.sin(a)]
    }
    // Two swings, each asking for a live solve: 30 then 90, both on a tick. The
    // grab was at screen bearing 90, so the arm bearings are 120 and 180.
    const at30 = replay.move(armAt(120))
    const at90 = replay.move(armAt(180))
    expect(Math.round(at30.swing / DEG)).toBe(30)
    expect(Math.round(at90.swing / DEG)).toBe(90)
    expect(solver.pending()).toBe(2)
    return { solver, replay, expected: (swingDeg: number) =>
      rotateTransformAboutPoint(IDENTITY_TRANSFORM, FACE_ON.axis, swingDeg * DEG, [0, 0, 0]) }
  }

  it('a live solve landing late and out of order leaves the drawn pose on the latest swing', () => {
    const { solver, expected } = twoSwingReplay()

    // The tick requested at 30 degrees lands after the 90 degree one was asked
    // for. The drain's version guard drops it, so the drawn pose stays where it
    // already was (the seed) instead of jumping back to the stale 30-degree swing.
    solver.resolve(0)
    expect(transformsEqual(useAssemblyStore.getState().manipulation!.current, IDENTITY_TRANSFORM)).toBe(true)
    expect(transformsEqual(
      drawnPose('p1', useAssemblyStore.getState().manipulation, {}, {}),
      IDENTITY_TRANSFORM,
    )).toBe(true)

    // The tick the pointer actually asked for lands and agrees with the swing.
    solver.resolve(0)
    expect(transformsEqual(useAssemblyStore.getState().manipulation!.current, expected(90))).toBe(true)
  })

  // The guard is the whole protection: setDragSolvedPose itself has no staleness
  // input, so a caller that applies a superseded tick drags the part back to the
  // swing that tick was solved for.
  it('without the staleness guard the same tick would drag the part back', () => {
    const { solver, expected } = twoSwingReplay()

    solver.resolve(0, { guard: false })
    const current = useAssemblyStore.getState().manipulation!.current
    expect(transformsEqual(current, expected(30))).toBe(true)
    expect(transformsEqual(current, expected(90))).toBe(false)
  })
})
