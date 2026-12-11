// Stage 1 of the triad angle snap: the pure math the ring drag authors with.

import { describe, it, expect } from 'vitest'
import {
  SNAP_STEP_DEG,
  SNAP_TOLERANCE_DEG,
  SNAP_RELEASE_DEG,
  ARM_ENTER_FRACTION,
  ARM_RELEASE_FRACTION,
  snapArmedAtRadius,
  snapSwing,
  datumAngle,
  snapTickAngles,
} from '@/utils/gizmoAngleSnap'
import { GIZMO_PIXELS, RING_RADIUS } from '@/utils/gizmoPickGeometry'

const deg = (d: number) => d * Math.PI / 180
const toDeg = (r: number) => r * 180 / Math.PI

describe('snapSwing', () => {
  it('pulls a swing inside the band onto the nearest multiple of the step', () => {
    const r = snapSwing(deg(29))
    expect(r.snapped).toBe(true)
    expect(toDeg(r.angle)).toBeCloseTo(30, 9)
    expect(r.step).toBe(2)
  })

  it('leaves a swing between two bands exactly where the user put it', () => {
    const r = snapSwing(deg(22))
    expect(r.snapped).toBe(false)
    expect(toDeg(r.angle)).toBeCloseTo(22, 9)
  })

  it('reports an untouched swing to the caller bit for bit', () => {
    // Stage 2 feeds this straight back into the drag, so free motion must not
    // pick up rounding on its way through.
    const swing = deg(22.375)
    expect(snapSwing(swing).angle).toBe(swing)
  })

  it('snaps a swing that is already on a step', () => {
    const r = snapSwing(deg(45))
    expect(r.snapped).toBe(true)
    expect(toDeg(r.angle)).toBeCloseTo(45, 9)
    expect(r.step).toBe(3)
  })

  it('treats a swing sitting exactly on the tolerance boundary as snapped', () => {
    const r = snapSwing(deg(SNAP_STEP_DEG - SNAP_TOLERANCE_DEG))
    expect(r.snapped).toBe(true)
    expect(toDeg(r.angle)).toBeCloseTo(SNAP_STEP_DEG, 9)
  })

  it('leaves a swing just outside the tolerance boundary free', () => {
    const r = snapSwing(deg(SNAP_STEP_DEG - SNAP_TOLERANCE_DEG - 0.01))
    expect(r.snapped).toBe(false)
  })

  it('holds a snapped swing past the entry band, out to the release band', () => {
    // The entry band is 4 degrees around the tick; once on it, the cursor may
    // wander to 6 before the drag lets go, and a still cursor at the edge cannot
    // flip back and forth.
    const atEntryEdge = deg(SNAP_STEP_DEG - SNAP_TOLERANCE_DEG)
    expect(snapSwing(atEntryEdge, true, true).snapped).toBe(true)
    expect(snapSwing(deg(SNAP_STEP_DEG + SNAP_RELEASE_DEG), true, true).snapped).toBe(true)
    expect(snapSwing(deg(SNAP_STEP_DEG + SNAP_RELEASE_DEG + 0.01), true, true).snapped).toBe(false)
  })

  it('does not widen the band for a swing that was free last sample', () => {
    // 20 is outside the 4 degree entry band but inside the 6 degree release one.
    expect(snapSwing(deg(SNAP_STEP_DEG + 5), true, false).snapped).toBe(false)
    expect(snapSwing(deg(SNAP_STEP_DEG + 5), true, true).snapped).toBe(true)
  })

  it('snaps a zero swing, so a nudge that goes nowhere authors nothing', () => {
    const r = snapSwing(0)
    expect(r.snapped).toBe(true)
    expect(r.angle).toBe(0)
    expect(r.step).toBe(0)
  })

  it('snaps negative swings symmetrically', () => {
    const r = snapSwing(deg(-31))
    expect(r.snapped).toBe(true)
    expect(toDeg(r.angle)).toBeCloseTo(-30, 9)
    expect(r.step).toBe(-2)
  })

  it('leaves a negative swing between bands free', () => {
    expect(snapSwing(deg(-22)).snapped).toBe(false)
  })

  it('follows an unwrapped swing past a full turn instead of wrapping it', () => {
    // unwrapAngle keeps growing without bound, and the part receives the total,
    // so 719 deg must resolve to 720 deg and never fall back to 0.
    const r = snapSwing(deg(719))
    expect(r.snapped).toBe(true)
    expect(toDeg(r.angle)).toBeCloseTo(720, 6)
    expect(r.step).toBe(48)
  })

  it('keeps a free swing past a full turn at its full magnitude', () => {
    const r = snapSwing(deg(725))
    expect(r.snapped).toBe(false)
    expect(toDeg(r.angle)).toBeCloseTo(725, 9)
  })

  it('follows an unwrapped negative swing past a full turn', () => {
    const r = snapSwing(deg(-406))
    expect(r.snapped).toBe(true)
    expect(toDeg(r.angle)).toBeCloseTo(-405, 6)
    expect(r.step).toBe(-27)
  })
})

describe('snapArmedAtRadius', () => {
  const RING = 1  // one drawn unit; the caller passes sample and ring in the same units

  it('arms a sample inside the ring and disarms one outside it', () => {
    expect(snapArmedAtRadius(RING * 0.5, RING)).toBe(true)
    expect(snapArmedAtRadius(RING * 1.5, RING)).toBe(false)
  })

  it('arms the hub, so a cursor dragged toward the centre never loses the ticks', () => {
    expect(snapArmedAtRadius(0, RING)).toBe(true)
  })

  it('opens only inside the ring when it starts disarmed, and holds on to the rim once armed', () => {
    // The grab lands on the ring, so the gate opens armed; from there the rim
    // belongs to the snapping side and only pulling clear disarms it.
    expect(snapArmedAtRadius(RING, RING, true)).toBe(true)
    expect(snapArmedAtRadius(RING, RING)).toBe(false)
    expect(snapArmedAtRadius(RING * ARM_ENTER_FRACTION, RING)).toBe(true)
    expect(snapArmedAtRadius(RING * (ARM_ENTER_FRACTION + 0.01), RING)).toBe(false)
  })

  it('gives an armed sample a dead band before it disarms', () => {
    expect(snapArmedAtRadius(RING * ARM_RELEASE_FRACTION, RING, true)).toBe(true)
    expect(snapArmedAtRadius(RING * (ARM_RELEASE_FRACTION + 0.01), RING, true)).toBe(false)
    // Inside the release edge it stays armed however long the cursor sits there.
    expect(snapArmedAtRadius(RING * 0.99, RING, true)).toBe(true)
  })

  it('the caller scales the ring radius, so the same sample follows the drawn circle', () => {
    // The triad is screen-scaled: zooming IN raises camera.zoom, which shrinks
    // p2w and with it the ring's world radius, so one and the same world sample
    // falls outside the circle it was inside of a moment earlier.
    const scaleAt = (zoom: number) => GIZMO_PIXELS / zoom  // p2w is 1 / zoom for the ortho camera
    const sample = RING_RADIUS * GIZMO_PIXELS / 4  // exactly the rim at zoom 4

    expect(snapArmedAtRadius(sample, RING_RADIUS * scaleAt(2))).toBe(true)  // zoomed out: ring is wider
    expect(snapArmedAtRadius(sample, RING_RADIUS * scaleAt(8))).toBe(false)  // zoomed in: ring has shrunk past it
  })
})

describe('snapSwing while disarmed', () => {
  it('leaves an angle sitting on a tick exactly where the cursor put it', () => {
    const swing = deg(30)
    const r = snapSwing(swing, false)
    expect(r.snapped).toBe(false)
    expect(r.angle).toBe(swing)
  })

  it('leaves an angle inside the tolerance band free too: the gate outranks it', () => {
    const swing = deg(29)
    expect(snapSwing(swing, false)).toMatchObject({ angle: swing, snapped: false })
  })

  it('still snaps once armed again, so the band survives the gate', () => {
    expect(toDeg(snapSwing(deg(29), true).angle)).toBeCloseTo(30, 9)
  })
})

describe('datumAngle', () => {
  it('rounds an arbitrary grab bearing down to the nearest quarter turn', () => {
    expect(toDeg(datumAngle(deg(20)))).toBeCloseTo(0, 9)
    expect(toDeg(datumAngle(deg(100)))).toBeCloseTo(90, 9)
  })

  it('rounds a bearing up when the next quarter is the nearer one', () => {
    expect(toDeg(datumAngle(deg(200)))).toBeCloseTo(180, 9)
    expect(toDeg(datumAngle(deg(260)))).toBeCloseTo(270, 9)
  })

  it('carries a bearing in the last quarter to a full turn rather than back to zero', () => {
    // The datum is a bearing the dial draws, and cos/sin do not care that it
    // reads 360; leaving it unwrapped keeps it adjacent to the swing it pairs with.
    expect(toDeg(datumAngle(deg(320)))).toBeCloseTo(360, 9)
  })

  it('resolves a grab exactly between two quarters upward', () => {
    expect(toDeg(datumAngle(deg(45)))).toBeCloseTo(90, 9)
    expect(toDeg(datumAngle(deg(-45)))).toBeCloseTo(0, 9)
  })

  it('handles negative bearings, which atan2 hands us for half the ring', () => {
    expect(toDeg(datumAngle(deg(-100)))).toBeCloseTo(-90, 9)
    expect(toDeg(datumAngle(deg(-170)))).toBeCloseTo(-180, 9)
  })

  it('always lands on a tick, since a quarter turn is a whole number of steps', () => {
    for (const bearing of [17, 88, 191, 274, -63, -212]) {
      const stepped = toDeg(datumAngle(deg(bearing))) / SNAP_STEP_DEG
      expect(stepped).toBeCloseTo(Math.round(stepped), 9)
    }
  })
})

describe('snapTickAngles', () => {
  it('covers the full circle once at the snap step', () => {
    const ticks = snapTickAngles()
    expect(ticks).toHaveLength(360 / SNAP_STEP_DEG)
    expect(toDeg(ticks[0])).toBeCloseTo(0, 9)
    expect(toDeg(ticks[1])).toBeCloseTo(SNAP_STEP_DEG, 9)
    expect(toDeg(ticks[ticks.length - 1])).toBeCloseTo(360 - SNAP_STEP_DEG, 9)
  })

  it('does not repeat the zero tick at the far end', () => {
    expect(snapTickAngles().every(a => a < Math.PI * 2)).toBe(true)
  })

  it('hands out a fresh array, so a renderer cannot corrupt the shared one', () => {
    expect(snapTickAngles()).not.toBe(snapTickAngles())
    expect(snapTickAngles()).toEqual(snapTickAngles())
  })
})
