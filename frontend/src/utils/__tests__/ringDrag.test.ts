// The rotation-ring drag law, on its own. The assembly pointer and the section
// rings both call this, so these are the cases that used to live inside the
// assembly adapter's tests: a quarter turn, unwrapping past a half turn, the
// 15-degree snap and its radius gate, and the datum.
import { describe, it, expect } from 'vitest'
import { beginRingDrag, moveRingDrag } from '@/utils/ringDrag'
import { RING_RADIUS } from '@/utils/gizmoPickGeometry'
import type { Ray } from '@/utils/gizmoMath'
import type { Vec3 } from '@/utils/transform3d'

const DEG = Math.PI / 180
const Z_AXIS: [number, number, number] = [0, 0, 1]
const X_REF: [number, number, number] = [1, 0, 0]

// A pointer on the Z ring at `deg` around the gizmo, sighted down -Z.
const armAt = (deg: number, radius = 5): Ray => {
  const a = deg * DEG
  return { origin: [Math.cos(a) * radius, Math.sin(a) * radius, 10], direction: [0, 0, -1] }
}

const grab = (at = armAt(0)) => {
  const drag = beginRingDrag(at, [0, 0, 0], Z_AXIS, X_REF)
  if (!drag) throw new Error('ring grab missed its plane')
  return drag
}

describe('beginRingDrag', () => {
  it('starts on the datum of the grabbed bearing, rounded to a quarter turn', () => {
    expect(grab(armAt(0)).datum).toBeCloseTo(0, 12)
    expect(grab(armAt(70)).datum).toBeCloseTo(Math.PI / 2, 12)
    // The signed angle wraps at half a turn, and the datum follows: 200 degrees
    // is read as -160 and rounds to -180.
    expect(grab(armAt(200)).datum).toBeCloseTo(-Math.PI, 12)
    expect(grab(armAt(0)).swing).toBe(0)
  })

  it('refuses a ray that never meets the ring plane', () => {
    // The ray runs inside the ring's own plane: no bearing is readable.
    expect(beginRingDrag({ origin: [0, 0, 0], direction: [1, 0, 0] }, [0, 0, 0], Z_AXIS, X_REF)).toBeNull()
  })
})

describe('moveRingDrag', () => {
  it('a quarter turn reads a quarter turn', () => {
    const drag = grab()
    expect(moveRingDrag(drag, armAt(90))!.swing).toBeCloseTo(Math.PI / 2, 12)
  })

  it('unwraps past a half turn instead of flipping sign', () => {
    const drag = grab()
    // The raw accumulator, not the applied swing: the snap may pull a reading
    // onto a tick on the way through.
    for (const deg of [90, 170, 250, 330, 400]) {
      moveRingDrag(drag, armAt(deg))
      expect(drag.swing / DEG).toBeCloseTo(deg, 9)
    }
  })

  it('snaps to a 15 degree step inside the tolerance band', () => {
    const drag = grab()
    const moved = moveRingDrag(drag, armAt(88), 10)!
    expect(moved.swing / DEG).toBeCloseTo(90, 10)
    expect(moved.snapped).toBe(true)
  })

  it('between two bands the swing is handed back untouched', () => {
    const drag = grab()
    const moved = moveRingDrag(drag, armAt(82), 10)!
    expect(moved.swing / DEG).toBeCloseTo(82, 9)
    expect(moved.snapped).toBe(false)
  })

  it('pulling outside the ring disarms the snap, however close to a tick', () => {
    const drag = grab()
    const scale = 10
    const outside = RING_RADIUS * scale * 1.6
    const moved = moveRingDrag(drag, armAt(88, outside), scale)!
    expect(moved.snapArmed).toBe(false)
    expect(moved.swing / DEG).toBeCloseTo(88, 9)
    // A caller with no camera to measure keeps the feature the user asked for.
    expect(moveRingDrag(drag, armAt(88), undefined)!.snapArmed).toBe(true)
  })

  it('the accumulator carries the raw swing, not the snapped one', () => {
    const drag = grab()
    moveRingDrag(drag, armAt(88))  // snaps to 90, raw stays 88
    // 179 back from 88 is 181 on from 90: only the raw accumulation gets this.
    const moved = moveRingDrag(drag, armAt(269))!
    expect(moved.swing / DEG).toBeCloseTo(-90, 10)
  })

  it('a move whose ray never meets the ring plane leaves the swing alone', () => {
    const drag = grab()
    const before = drag.swing
    expect(moveRingDrag(drag, { origin: [0, 0, 0], direction: [1, 0, 0] })).toBeNull()
    expect(drag.swing).toBe(before)
  })
})

// The screen-space law: the swing is the cursor's bearing about the ring's
// projected centre, so the rate the part turns is the rate the user's hand
// turns, at any view angle. These rings are the same shapes the viewport hands
// it, written out by hand: a projection into pixels with y down and a camera
// forward direction.
describe('moveRingDrag in screen space', () => {
  const SCALE = 10  // pixels per world unit
  const project = (p: Vec3): [number, number] => [p[0] * SCALE, -p[1] * SCALE]
  const screenAt = (p: Vec3, viewForward: Vec3 = [0, 0, -1]) => ({
    cursor: project(p),
    project,
    viewForward,
  })
  const rayTo = (p: Vec3): Ray => ({ origin: [p[0], p[1], 10], direction: [0, 0, -1] })

  const begin = (at: Vec3, axis: Vec3 = Z_AXIS, reference: Vec3 = X_REF, forward: Vec3 = [0, 0, -1]) => {
    const drag = beginRingDrag(rayTo(at), [0, 0, 0], axis, reference, screenAt(at, forward))
    if (!drag) throw new Error('ring grab missed')
    return drag
  }

  it('a quarter turn of the cursor reads a quarter turn', () => {
    const drag = begin([5, 0, 0])
    expect(moveRingDrag(drag, rayTo([0, 5, 0]), undefined, screenAt([0, 5, 0]))!.swing).toBeCloseTo(Math.PI / 2, 12)
  })

  it('reads the cursor, not the world plane, on a ring seen nearly edge-on', () => {
    // The plane 10 degrees off edge-on: its intersection travels many world
    // units per pixel, but the cursor's bearing is exact.
    const tilt = 80 * DEG
    const axis: Vec3 = [Math.sin(tilt), 0, Math.cos(tilt)]
    const reference: Vec3 = [Math.cos(tilt), 0, -Math.sin(tilt)]
    const drag = begin([0, 5, 0], axis, reference)
    const at = [-5 * Math.sin(22.5 * DEG), 5 * Math.cos(22.5 * DEG), 0] as Vec3
    const moved = moveRingDrag(drag, rayTo(at), undefined, screenAt(at))!
    expect(moved.swing / DEG).toBeCloseTo(22.5, 9)
    expect(moved.snapped).toBe(false)
  })

  it('holds the bearing inside the dead zone instead of spinning on noise', () => {
    const drag = begin([5, 0, 0])
    // A wide quarter turn first, so a held reading is distinguishable from zero.
    const quarter = moveRingDrag(drag, rayTo([0, 5, 0]), undefined, screenAt([0, 5, 0]))!
    expect(quarter.swing).toBeCloseTo(Math.PI / 2, 12)
    // Then millimetres from the centre, all around it: nothing may move.
    for (const at of [[0.1, 0, 0], [0, 0.1, 0], [-0.1, 0, 0], [0, -0.1, 0]] as Vec3[]) {
      expect(moveRingDrag(drag, rayTo(at), undefined, screenAt(at))!.swing).toBeCloseTo(Math.PI / 2, 12)
    }
  })

  it('turns the other way when the axis points away from the camera', () => {
    const drag = begin([5, 0, 0], Z_AXIS, X_REF, [0, 0, 1])
    const moved = moveRingDrag(drag, rayTo([0, 5, 0]), undefined, screenAt([0, 5, 0], [0, 0, 1]))!
    expect(moved.swing).toBeCloseTo(-Math.PI / 2, 12)
  })

  it('opens a ring whose plane the ray never meets, once it can be projected', () => {
    const at: Vec3 = [5, 0, 0]
    const drag = beginRingDrag(
      { origin: [0, 0, 0], direction: [1, 0, 0] }, [0, 0, 0], Z_AXIS, X_REF, screenAt(at),
    )
    expect(drag).not.toBeNull()
    expect(drag!.screen).not.toBeNull()
    expect(drag!.datum).toBeCloseTo(0, 12)
  })

  it('a drag that opened in screen space ignores a plane-only move', () => {
    const drag = begin([5, 0, 0])
    const before = drag.swing
    expect(moveRingDrag(drag, rayTo([0, 5, 0]))).toBeNull()
    expect(drag.swing).toBe(before)
  })
})
