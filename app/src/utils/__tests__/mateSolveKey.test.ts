import { describe, it, expect } from 'vitest'
import type { MateFeatureDef } from '@/types/cad'
import { mateSolveKey } from '@/utils/mateSolveKey'

// Required so adding an optional field to MateFeatureDef fails type-check here
// until this test covers it too.
const base: Required<MateFeatureDef> = {
  kind: 'fixed',
  label: 'Fixed 1',
  ref_a: { part: 'p1', anchor: 'a1' },
  ref_b: { part: 'p2', anchor: 'b2' },
  flip: false,
  ratio: 1,
  offset: { x: 1, y: 2, z: 3 },
  angle: 30,
  radius: 4,
  limit_min: -10,
  limit_max: 10,
}

describe('mateSolveKey', () => {
  it('is unchanged by a label rename', () => {
    const renamed: MateFeatureDef = { ...base, label: 'Renamed' }
    expect(mateSolveKey(renamed)).toBe(mateSolveKey(base))
  })

  it('changes for every solve field of the mate type', () => {
    const variants: Record<keyof MateFeatureDef, MateFeatureDef> = {
      kind: { ...base, kind: 'sliding' },
      label: { ...base, label: 'Renamed' },
      ref_a: { ...base, ref_a: { part: 'p9', anchor: 'a1' } },
      ref_b: { ...base, ref_b: { part: 'p2', anchor: 'b9' } },
      flip: { ...base, flip: true },
      ratio: { ...base, ratio: 2 },
      offset: { ...base, offset: { x: 9, y: 2, z: 3 } },
      angle: { ...base, angle: 45 },
      radius: { ...base, radius: 9 },
      limit_min: { ...base, limit_min: -20 },
      limit_max: { ...base, limit_max: 20 },
    }
    expect(Object.keys(variants).sort()).toEqual(Object.keys(base).sort())
    for (const key of Object.keys(base) as (keyof MateFeatureDef)[]) {
      if (key === 'label') continue
      expect(mateSolveKey(variants[key]), `${key} should change the key`).not.toBe(mateSolveKey(base))
    }
  })

  it('changes when either part or anchor of either reference changes', () => {
    for (const field of ['ref_a', 'ref_b'] as const) {
      const other = field === 'ref_a' ? 'ref_b' : 'ref_a'
      const baseKey = mateSolveKey(base)
      const partChanged: MateFeatureDef = {
        ...base,
        [field]: { ...base[field], part: 'p9' },
        [other]: base[other],
      }
      const anchorChanged: MateFeatureDef = {
        ...base,
        [field]: { ...base[field], anchor: 'a9' },
        [other]: base[other],
      }
      expect(mateSolveKey(partChanged)).not.toBe(baseKey)
      expect(mateSolveKey(anchorChanged)).not.toBe(baseKey)
    }
  })

  it('canonicalizes an offset vector independently of property order', () => {
    expect(mateSolveKey({ ...base, offset: { z: 3, x: 1, y: 2 } })).toBe(mateSolveKey(base))
  })
})
