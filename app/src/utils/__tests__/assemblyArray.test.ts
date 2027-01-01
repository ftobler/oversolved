import { describe, it, expect } from 'vitest'
import type { Transform3D } from '@/types/cad'
import {
  planPartArray, validateArrayParams,
  type ArraySource, type CircularArrayParams, type LinearArrayParams,
} from '@/utils/assemblyArray'
import {
  IDENTITY_TRANSFORM, quatFromAxisAngle, rotateVector, transformQuat,
} from '@/utils/transform3d'
import { MAX_ARRAY_COUNT } from '@/utils/core/arrayLimits'

const linear = (patch: Partial<LinearArrayParams> = {}): LinearArrayParams => ({
  count: 2, pitch: 20, axis: 'x', invert: false, centered: false, ...patch,
})
const circular = (patch: Partial<CircularArrayParams> = {}): CircularArrayParams => ({
  count: 4, angle: 360, equalSpacing: true, centered: false, axis: 'y', invertAxis: false, ...patch,
})
const at = (x = 0, y = 0, z = 0, patch: Partial<Transform3D> = {}): Transform3D => ({
  ...IDENTITY_TRANSFORM, tx: x, ty: y, tz: z, ...patch,
})
const source = (handle: string, docId: string, transform: Transform3D, docRev = 1): ArraySource => ({
  handle, docId, docRev, transform,
})

function expectCloseVec(actual: readonly number[], expected: readonly number[], digits = 9) {
  expect(actual).toHaveLength(expected.length)
  expected.forEach((value, i) => expect(actual[i]).toBeCloseTo(value, digits))
}

describe('linear part arrays', () => {
  it('places count - 1 copies at pitch multiples along X', () => {
    const plan = planPartArray([source('a', 'doc-a', at(5, 0, 0), 3)], linear({ count: 3, pitch: 20 }))
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.parts).toHaveLength(2)
    expect(plan.parts.map(part => part.docId)).toEqual(['doc-a', 'doc-a'])
    expect(plan.parts.map(part => part.docRev)).toEqual([3, 3])
    expect(plan.parts.map(part => part.transform!.tx)).toEqual([25, 45])
    expect(plan.parts.map(part => part.transform!.ty)).toEqual([0, 0])
    expect(plan.parts.map(part => part.transform!.tz)).toEqual([0, 0])
  })

  it('generates both sides when centered', () => {
    const plan = planPartArray([source('a', 'doc-a', at())], linear({ count: 2, centered: true, pitch: 10 }))
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.parts.map(part => part.transform!.tx)).toEqual([10, -10])
  })

  it('moves along Y and Z, and invert flips the sign', () => {
    const y = planPartArray([source('a', 'doc-a', at())], linear({ axis: 'y', pitch: 7 }))
    const z = planPartArray([source('a', 'doc-a', at())], linear({ axis: 'z', pitch: 7 }))
    const inverted = planPartArray([source('a', 'doc-a', at())], linear({ axis: 'x', pitch: 7, invert: true }))
    expect(y.ok && y.parts[0].transform).toMatchObject({ tx: 0, ty: 7, tz: 0 })
    expect(z.ok && z.parts[0].transform).toMatchObject({ tx: 0, ty: 0, tz: 7 })
    expect(inverted.ok && inverted.parts[0].transform).toMatchObject({ tx: -7, ty: 0, tz: 0 })
  })

  it('scales by pitch and keeps the source orientation', () => {
    const q = quatFromAxisAngle([0, 0, 1], Math.PI / 2)
    const sourceTransform = at(1, 2, 3, { qx: q[0], qy: q[1], qz: q[2], qw: q[3] })
    const plan = planPartArray([source('a', 'doc-a', sourceTransform)], linear({ count: 3, pitch: 7.5 }))
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.parts[0].transform).toMatchObject({
      tx: 8.5, ty: 2, tz: 3, qx: q[0], qy: q[1], qz: q[2], qw: q[3],
    })
    expect(plan.parts[1].transform!.tx).toBeCloseTo(16, 9)
  })

  it('maps every offset across every source in document order, keeping relative poses', () => {
    const sources = [
      source('a', 'doc-a', at(0, 0, 0)),
      source('b', 'doc-b', at(100, 0, 5)),
    ]
    const plan = planPartArray(sources, linear({ count: 3, pitch: 20 }))
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.parts.map(part => part.docId)).toEqual(['doc-a', 'doc-b', 'doc-a', 'doc-b'])
    expect(plan.parts.map(part => part.transform!.tx)).toEqual([20, 120, 40, 140])
    expect(plan.parts.map(part => part.transform!.tz)).toEqual([0, 5, 0, 5])
  })

  it('leaves fixed absent on copies', () => {
    const plan = planPartArray([source('a', 'doc-a', at())], linear({ count: 3 }))
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    for (const part of plan.parts) expect(part).not.toHaveProperty('fixed')
  })

  it('count 1 is valid and produces no copies', () => {
    expect(validateArrayParams('linear', linear({ count: 1 }), 1)).toEqual({ ok: true })
    expect(planPartArray([source('a', 'doc-a', at())], linear({ count: 1 }))).toEqual({ ok: true, parts: [] })
  })

  it('refuses a negative or non-finite pitch', () => {
    for (const pitch of [-1, NaN, Infinity]) {
      const result = planPartArray([source('a', 'doc-a', at())], linear({ pitch }))
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toMatch(/pitch/)
    }
    expect(planPartArray([source('a', 'doc-a', at())], linear({ pitch: 0 })).ok).toBe(true)
  })

  it('refuses an invalid count and malformed or empty sources', () => {
    for (const count of [0, 1.5, MAX_ARRAY_COUNT + 1]) {
      expect(validateArrayParams('linear', linear({ count }), 1).ok).toBe(false)
    }
    const empty = planPartArray([], linear())
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.error).toContain('select a part')
    const badTransform = planPartArray(
      [source('a', 'doc-a', at(0, 0, 0, { tx: NaN }))],
      linear(),
    )
    expect(badTransform.ok).toBe(false)
    if (!badTransform.ok) expect(badTransform.error).toContain('non-finite')
    const badHandle = planPartArray(
      [{ handle: '', docId: 'doc-a', docRev: 1, transform: at() }],
      linear(),
    )
    expect(badHandle.ok).toBe(false)
    const duplicate = planPartArray(
      [source('a', 'doc-a', at()), source('a', 'doc-b', at())],
      linear(),
    )
    expect(duplicate.ok).toBe(false)
  })

  it('enforces the centered per-source limit at 500 and refuses 501', () => {
    const allowed = planPartArray([source('a', 'doc-a', at())], linear({ count: 500, centered: true }))
    expect(allowed.ok).toBe(true)
    if (allowed.ok) expect(allowed.parts).toHaveLength(998)
    const refused = planPartArray([source('a', 'doc-a', at())], linear({ count: 501, centered: true }))
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.error).toContain(String(MAX_ARRAY_COUNT))
  })

  it('caps the total new copies across all sources at MAX_ARRAY_COUNT', () => {
    const twoSources = [source('a', 'doc-a', at()), source('b', 'doc-b', at())]
    const allowed = planPartArray(twoSources, linear({ count: 501 }))
    expect(allowed.ok).toBe(true)
    if (allowed.ok) expect(allowed.parts).toHaveLength(1000)
    const refused = planPartArray(twoSources, linear({ count: 502 }))
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.error).toContain(String(MAX_ARRAY_COUNT))
  })
})

describe('circular part arrays', () => {
  it('spreads a full turn evenly by the generated total', () => {
    const plan = planPartArray([source('a', 'doc-a', at(10, 0, 0))], circular({ count: 4, angle: 360 }))
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.parts).toHaveLength(3)
    expect(plan.parts[0].transform!.tx).toBeCloseTo(0, 9)
    expect(plan.parts[0].transform!.ty).toBeCloseTo(0, 9)
    expect(plan.parts[0].transform!.tz).toBeCloseTo(-10, 9)
    expect(plan.parts[1].transform!.tx).toBeCloseTo(-10, 9)
    expect(plan.parts[1].transform!.tz).toBeCloseTo(0, 9)
    expect(plan.parts[2].transform!.tx).toBeCloseTo(0, 9)
    expect(plan.parts[2].transform!.tz).toBeCloseTo(10, 9)
  })

  it('uses the generated total when centered, including both sides', () => {
    const plan = planPartArray(
      [source('a', 'doc-a', at(10, 0, 0))],
      circular({ count: 2, angle: 360, centered: true }),
    )
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.parts).toHaveLength(2)
    // 2 * count - 1 = 3 slots, so +/-120 degrees.
    expect(plan.parts[0].transform!.tx).toBeCloseTo(-5, 9)
    expect(plan.parts[0].transform!.tz).toBeCloseTo(-10 * Math.sqrt(3) / 2, 9)
    expect(plan.parts[1].transform!.tx).toBeCloseTo(-5, 9)
    expect(plan.parts[1].transform!.tz).toBeCloseTo(10 * Math.sqrt(3) / 2, 9)
  })

  it('puts a smaller sweep on the sweep ends, centered or not', () => {
    const uncentered = planPartArray(
      [source('a', 'doc-a', at(10, 0, 0))],
      circular({ count: 3, angle: 90, axis: 'z' }),
    )
    expect(uncentered.ok).toBe(true)
    if (!uncentered.ok) return
    const points = uncentered.parts.map(part => [part.transform!.tx, part.transform!.ty])
    expectCloseVec(points[0], [10 * Math.cos(Math.PI / 4), 10 * Math.sin(Math.PI / 4)], 9)
    expectCloseVec(points[1], [0, 10], 9)

    const centered = planPartArray(
      [source('a', 'doc-a', at(10, 0, 0))],
      circular({ count: 3, angle: 90, axis: 'z', centered: true }),
    )
    expect(centered.ok).toBe(true)
    if (!centered.ok) return
    const angles = centered.parts.map(part => Math.atan2(part.transform!.ty, part.transform!.tx))
    expectCloseVec(
      angles.map(value => (value * 180) / Math.PI),
      [22.5, -22.5, 45, -45],
      9,
    )
  })

  it('treats equal spacing off as the angle between neighbours and allows past 360', () => {
    const stepped = planPartArray(
      [source('a', 'doc-a', at(10, 0, 0))],
      circular({ count: 3, angle: 45, equalSpacing: false, axis: 'z' }),
    )
    expect(stepped.ok).toBe(true)
    if (!stepped.ok) return
    const angles = stepped.parts.map(part => Math.atan2(part.transform!.ty, part.transform!.tx) * 180 / Math.PI)
    expectCloseVec(angles, [45, 90], 9)
    expect(planPartArray(
      [source('a', 'doc-a', at(10, 0, 0))],
      circular({ count: 2, angle: 400, equalSpacing: false, axis: 'z' }),
    ).ok).toBe(true)
  })

  it('turns about X, Y and Z through the assembly origin', () => {
    const x = planPartArray(
      [source('a', 'doc-a', at(0, 10, 0))],
      circular({ count: 2, angle: 90, equalSpacing: false, axis: 'x' }),
    )
    expect(x.ok).toBe(true)
    if (x.ok) {
      expect(x.parts[0].transform!.tx).toBeCloseTo(0, 9)
      expect(x.parts[0].transform!.ty).toBeCloseTo(0, 9)
      expect(x.parts[0].transform!.tz).toBeCloseTo(10, 9)
    }
    const z = planPartArray(
      [source('a', 'doc-a', at(10, 0, 0))],
      circular({ count: 2, angle: 90, equalSpacing: false, axis: 'z' }),
    )
    expect(z.ok).toBe(true)
    if (z.ok) {
      expect(z.parts[0].transform!.tx).toBeCloseTo(0, 9)
      expect(z.parts[0].transform!.ty).toBeCloseTo(10, 9)
    }
  })

  it('invert axis reverses the sense of rotation', () => {
    const normal = planPartArray(
      [source('a', 'doc-a', at(10, 0, 0))],
      circular({ count: 2, angle: 90, equalSpacing: false, axis: 'y' }),
    )
    const inverted = planPartArray(
      [source('a', 'doc-a', at(10, 0, 0))],
      circular({ count: 2, angle: 90, equalSpacing: false, axis: 'y', invertAxis: true }),
    )
    expect(normal.ok && normal.parts[0].transform!.tz).toBeCloseTo(-10, 9)
    expect(inverted.ok && inverted.parts[0].transform!.tz).toBeCloseTo(10, 9)
  })

  it('rotates the source orientation with its position', () => {
    const q = quatFromAxisAngle([1, 0, 0], Math.PI / 2)
    const sourceTransform = at(10, 0, 0, { qx: q[0], qy: q[1], qz: q[2], qw: q[3] })
    const plan = planPartArray(
      [source('a', 'doc-a', sourceTransform)],
      circular({ count: 2, angle: 90, equalSpacing: false, axis: 'y' }),
    )
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    const copy = plan.parts[0].transform!
    expectCloseVec([copy.tx, copy.ty, copy.tz], [0, 0, -10], 9)
    // The source maps local +Y to world +Z; the quarter turn then carries it to +X.
    expectCloseVec(rotateVector(transformQuat(copy), [0, 1, 0]), [1, 0, 0], 9)
  })

  it('keeps a multi-source group rigid and in document order', () => {
    const sources = [
      source('a', 'doc-a', at(10, 0, 0)),
      source('b', 'doc-b', at(10, 0, 5)),
    ]
    const plan = planPartArray(sources, circular({ count: 2, angle: 90, equalSpacing: false, axis: 'y' }))
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.parts.map(part => part.docId)).toEqual(['doc-a', 'doc-b'])
    const a = plan.parts[0].transform!
    const b = plan.parts[1].transform!
    // The pair's offset (0, 0, 5) turns to (5, 0, 0).
    expectCloseVec([b.tx - a.tx, b.ty - a.ty, b.tz - a.tz], [5, 0, 0], 9)
  })

  it('refuses an angle at or below zero, and non-finite angles', () => {
    for (const angle of [0, -10, NaN, Infinity]) {
      const result = planPartArray([source('a', 'doc-a', at())], circular({ angle }))
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toContain('Invert axis')
    }
  })

  it('refuses equal spacing past a full turn but not equal spacing off', () => {
    const refused = validateArrayParams('circular', circular({ angle: 400, equalSpacing: true }), 1)
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.error).toContain('more than a full turn')
    expect(validateArrayParams('circular', circular({ angle: 400, equalSpacing: false }), 1)).toEqual({ ok: true })
  })

  it('catches circularStep errors into a refused result instead of throwing', () => {
    expect(() => validateArrayParams('circular', circular({ angle: 720, equalSpacing: true }), 1)).not.toThrow()
  })

  it('refuses step coincidence with the shared message', () => {
    const three = planPartArray(
      [source('a', 'doc-a', at())],
      circular({ count: 3, angle: 360, equalSpacing: false }),
    )
    expect(three.ok).toBe(false)
    if (!three.ok) {
      expect(three.error).toContain('lands on instance')
      expect(three.error).toContain('lower the count or change the angle')
    }
    const five = planPartArray(
      [source('a', 'doc-a', at())],
      circular({ count: 5, angle: 90, equalSpacing: false }),
    )
    expect(five.ok).toBe(false)
    if (!five.ok) expect(five.error).toContain('instance 4 lands on instance 0')
  })

  it('enforces the centered and cross-source limits', () => {
    const centered = planPartArray(
      [source('a', 'doc-a', at())],
      circular({ count: 500, angle: 360, centered: true }),
    )
    expect(centered.ok).toBe(true)
    if (centered.ok) expect(centered.parts).toHaveLength(998)
    const over = planPartArray(
      [source('a', 'doc-a', at())],
      circular({ count: 501, angle: 360, centered: true }),
    )
    expect(over.ok).toBe(false)
    if (!over.ok) expect(over.error).toContain(String(MAX_ARRAY_COUNT))

    const twoSources = [source('a', 'doc-a', at()), source('b', 'doc-b', at())]
    const allowed = planPartArray(twoSources, circular({ count: 501, angle: 360 }))
    expect(allowed.ok).toBe(true)
    if (allowed.ok) expect(allowed.parts).toHaveLength(1000)
    const refused = planPartArray(twoSources, circular({ count: 502, angle: 360 }))
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.error).toContain(String(MAX_ARRAY_COUNT))
  })

  it('count 1 is valid and produces no copies', () => {
    expect(planPartArray([source('a', 'doc-a', at())], circular({ count: 1 }))).toEqual({ ok: true, parts: [] })
  })
})
