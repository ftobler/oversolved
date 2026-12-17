import { describe, it, expect } from 'vitest'
import { linearHandle, angularHandle, revolveEndFactor, offsetAlong, HANDLE_MIN_VALUE, type FeatureHandle } from '../featureHandles'
import type { FeatureHandleData } from '@/types/cad'

// The kernel's FeatureHandle and the frontend's FeatureHandleData describe
// the same structured-clone payload crossing the worker boundary. Pin the
// shape so the kernel cannot drift from the frontend without a compile error.
// Only the worker -> main (FeatureHandle -> FeatureHandleData) direction is
// asserted: the reverse never crosses, and the kernel keeps its index
// signature for structured-clone tolerance.
describe('FeatureHandle -> FeatureHandleData contract', () => {
  it('a FeatureHandle is assignable to FeatureHandleData', () => {
    const h: FeatureHandle = linearHandle('distance', [0, 0, 0], [0, 0, 1], 1)!
    const d: FeatureHandleData = h
    expect(d.kind).toBe('linear')
  })
})

const close = (a: number[], b: number[]) => {
  expect(a.length).toBe(b.length)
  for (let i = 0; i < a.length; i++) expect(a[i]).toBeCloseTo(b[i], 9)
}

describe('offsetAlong', () => {
  it('offsets along the normalized direction', () => {
    close(offsetAlong([1, 2, 3], [0, 0, 2], 5)!, [1, 2, 8])
  })

  it('returns null for a degenerate direction', () => {
    expect(offsetAlong([0, 0, 0], [0, 0, 0], 5)).toBeNull()
  })
})

describe('linearHandle', () => {
  it('normalizes the direction and keeps the anchor as given', () => {
    const h = linearHandle('distance', [1, 1, 10], [0, 0, 3], 10)!
    expect(h.kind).toBe('linear')
    expect(h.field).toBe('distance')
    close(h.anchor, [1, 1, 10])
    close(h.direction, [0, 0, 1])
    expect(h.value).toBe(10)
    expect(h.unit_scale).toBe(1)
    expect(h.min).toBe(HANDLE_MIN_VALUE)
  })

  it('carries the symmetric half-travel unit scale', () => {
    const h = linearHandle('distance', [0, 0, 5], [0, 0, 1], 10, 0.5)!
    expect(h.unit_scale).toBe(0.5)
  })

  it('returns null for a degenerate direction', () => {
    expect(linearHandle('distance', [0, 0, 0], [0, 0, 0], 10)).toBeNull()
  })

  it('honours an explicit min so a signed handle can cross 0', () => {
    const h = linearHandle('distance', [0, 0, 0], [0, 0, 1], -3, 1, -1e6)!
    expect(h.min).toBe(-1e6)
    expect(h.value).toBe(-3)
    // The default stays the positive floor (extrude/fillet/chamfer).
    expect(linearHandle('distance', [0, 0, 0], [0, 0, 1], 1)!.min).toBe(HANDLE_MIN_VALUE)
  })
})

describe('revolveEndFactor', () => {
  it('maps reverse, symmetric and normal to the old sweep ends', () => {
    expect(revolveEndFactor('reverse')).toBe(-1)
    expect(revolveEndFactor('symmetric')).toBe(0.5)
    expect(revolveEndFactor('normal')).toBe(1)
    expect(revolveEndFactor('anything-else')).toBe(1)
  })
})

describe('angularHandle', () => {
  // Axis = +Z through origin, profile reference at x=2. A 90 degree normal
  // revolve puts the grab point at y=2 with the tangent pointing along -X.
  it('sweeps the reference point to the end angle at endFactor 1', () => {
    const h = angularHandle('angle', [0, 0, 0], [0, 0, 1], [2, 0, 5], 90, 1)!
    close(h.anchor, [0, 2, 5])
    close(h.direction, [-1, 0, 0])
    expect(h.value).toBe(90)
    expect(h.unit_scale).toBeCloseTo((2 * Math.PI) / 180, 12)
    expect(h.max).toBe(360)
  })

  it('endFactor 0.5 grabs the positive half-angle end at half scale', () => {
    const h = angularHandle('angle', [0, 0, 0], [0, 0, 1], [2, 0, 0], 180, 0.5)!
    close(h.anchor, [0, 2, 0])
    expect(h.unit_scale).toBeCloseTo((2 * Math.PI) / 360, 12)
  })

  it('endFactor -1 sweeps the other way and keeps drag-positive = value-positive', () => {
    const h = angularHandle('angle', [0, 0, 0], [0, 0, 1], [2, 0, 0], 90, -1)!
    close(h.anchor, [0, -2, 0])
    // Increasing a reverse angle sweeps further clockwise; at (0,-2) that
    // motion points along -X, so pulling -X grows the stored angle.
    close(h.direction, [-1, 0, 0])
    expect(h.unit_scale).toBeCloseTo((2 * Math.PI) / 180, 12)
  })

  it('endFactor 3 multiplies both the swept angle and the unit scale', () => {
    const h = angularHandle('angle', [0, 0, 0], [0, 0, 1], [2, 0, 0], 90, 3)!
    close(h.anchor, [0, -2, 0])
    close(h.direction, [1, 0, 0])
    expect(h.unit_scale).toBeCloseTo((2 * Math.PI * 3) / 180, 12)
    expect(h.max).toBe(360)
  })

  it('carries an explicit angular cap', () => {
    const h = angularHandle('angle', [0, 0, 0], [0, 0, 1], [2, 0, 0], 20, 3, 120)!
    expect(h.max).toBe(120)
  })

  it('revolve reverse sweeps the other way and keeps drag-positive = value-positive', () => {
    const h = angularHandle('angle', [0, 0, 0], [0, 0, 1], [2, 0, 0], 90, revolveEndFactor('reverse'))!
    close(h.anchor, [0, -2, 0])
    close(h.direction, [-1, 0, 0])
    expect(h.unit_scale).toBeCloseTo((2 * Math.PI) / 180, 12)
  })

  it('revolve symmetric grabs the positive half-angle end at half scale', () => {
    const h = angularHandle('angle', [0, 0, 0], [0, 0, 1], [2, 0, 0], 180, revolveEndFactor('symmetric'))!
    close(h.anchor, [0, 2, 0])
    expect(h.unit_scale).toBeCloseTo((2 * Math.PI) / 360, 12)
  })

  it('revolve normal keeps the old full-angle anchor', () => {
    const h = angularHandle('angle', [0, 0, 0], [0, 0, 1], [2, 0, 5], 90, revolveEndFactor('normal'))!
    close(h.anchor, [0, 2, 5])
    close(h.direction, [-1, 0, 0])
  })

  it('returns null when the reference point sits on the axis', () => {
    expect(angularHandle('angle', [0, 0, 0], [0, 0, 1], [0, 0, 7], 90, 1)).toBeNull()
  })

  it('returns null for a degenerate axis', () => {
    expect(angularHandle('angle', [0, 0, 0], [0, 0, 0], [2, 0, 0], 90, 1)).toBeNull()
  })
})
