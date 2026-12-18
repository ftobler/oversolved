import { describe, it, expect } from 'vitest'
import type { Axis3, PartFinish } from '@/types/cad'
import { finishKey, finishLabel, finishUpVector } from '@/components/Geometry3D/surfaceFinish'

describe('surface finish helpers', () => {
  it('labels every finish and smooth', () => {
    expect(finishLabel(null)).toBe('Smooth')
    expect(finishLabel(undefined)).toBe('Smooth')
    expect(finishLabel({ kind: 'textured' })).toBe('Textured')
    expect(finishLabel({ kind: 'fdm', up: 'z' })).toBe('FDM, Z up')
    expect(finishLabel({ kind: 'fdm', up: 'y' })).toBe('FDM, Y up')
    expect(finishLabel({ kind: 'fdm', up: 'x' })).toBe('FDM, X up')
  })

  it('maps every up axis to a unit axis-aligned vector', () => {
    for (const up of ['x', 'y', 'z'] as Axis3[]) {
      const vector = finishUpVector(up)
      expect(Math.hypot(...vector)).toBe(1)
      expect(vector.filter(component => component !== 0)).toHaveLength(1)
    }
    expect(finishUpVector('x')).toEqual([1, 0, 0])
    expect(finishUpVector('y')).toEqual([0, 1, 0])
    expect(finishUpVector('z')).toEqual([0, 0, 1])
  })

  it('keys one program per finish kind, not per direction', () => {
    const finishes: PartFinish[] = [
      { kind: 'fdm', up: 'x' },
      { kind: 'fdm', up: 'y' },
      { kind: 'fdm', up: 'z' },
    ]
    expect(new Set(finishes.map(finishKey)).size).toBe(1)
    expect(finishKey({ kind: 'fdm', up: 'z' })).toBe('finish:fdm')
    expect(finishKey({ kind: 'textured' })).toBe('finish:textured')
    expect(finishKey(null)).toBe('')
    expect(new Set([finishKey({ kind: 'textured' }), finishKey(finishes[0]), finishKey(null)]).size).toBe(3)
  })
})
