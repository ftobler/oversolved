import { describe, it, expect } from 'vitest'
import { lineRimGap, rimGap } from '@/utils/geometry/rimDistance'
import type { Point } from '@/types/cad'

const rim = (x: number, y: number, radius: number) => ({ at: [x, y] as Point, radius })

describe('rimGap', () => {
  it.each([
    ['beside', rim(0, 0, 2), rim(10, 0, 3), { p1: [2, 0], p2: [7, 0], side: 1 }],
    ['a point outside', rim(0, 0, 0), rim(10, 0, 3), { p1: [0, 0], p2: [7, 0], side: 1 }],
    ['the second inside', rim(0, 0, 9), rim(2, 0, 3), { p1: [9, 0], p2: [5, 0], side: -1 }],
    ['the first inside', rim(2, 0, 3), rim(0, 0, 9), { p1: [5, 0], p2: [9, 0], side: -1 }],
    ['a point inside', rim(2, 0, 0), rim(0, 0, 9), { p1: [2, 0], p2: [9, 0], side: -1 }],
  ])('measures %s', (_name, a, b, want) => {
    expect(rimGap(a, b)).toMatchObject({ ...want, open: true, concentric: null })
  })

  it('has no gap where the rims cross or touch', () => {
    for (const x of [4, 5]) {
      const gap = rimGap(rim(0, 0, 2), rim(x, 0, 3))
      expect(gap).toMatchObject({ open: false, side: 1 })
      expect(gap.p2).toEqual(gap.p1)
    }
  })

  it('names what sits at the other center', () => {
    expect(rimGap(rim(1, 1, 2), rim(1, 1, 3)).concentric).toBe('rim')
    expect(rimGap(rim(1, 1, 0), rim(1, 1, 3)).concentric).toBe('point')
  })
})

describe('lineRimGap', () => {
  it('measures at a right angle to the extended line, on either side', () => {
    expect(lineRimGap([0, 0], [1, 0], rim(20, 7, 2))).toMatchObject({ p1: [20, 0], p2: [20, 5], side: 1, open: true })
    expect(lineRimGap([0, 0], [1, 0], rim(20, -7, 2))).toMatchObject({ p1: [20, 0], p2: [20, -5], side: -1, open: true })
  })

  it('has no gap where the line cuts or touches the circle', () => {
    for (const y of [1, 2]) {
      expect(lineRimGap([0, 0], [1, 0], rim(20, y, 2))).toMatchObject({ p1: [20, 0], p2: [20, 0], open: false })
    }
  })
})
