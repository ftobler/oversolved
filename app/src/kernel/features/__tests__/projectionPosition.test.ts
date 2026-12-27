// "Has geometry" for a projection, in its two strengths: a stored block that is
// a position this kind can draw, and the narrower proof that there never was
// one. Only the second may cost the user a row.
import { describe, it, expect } from 'vitest'
import {
  defaultProjectionBlock, isProjectionPosition, neverHadCast, neverHadPosition,
} from '../projectionMembers'

describe('isProjectionPosition', () => {
  it('a point stored at the origin has a position', () => {
    expect(isProjectionPosition([0, 0], 'point')).toBe(true)
    expect(neverHadPosition([0, 0], 'point')).toBe(false)
  })

  it.each(['line', 'circle', 'arc', 'spline'])('a zero-size %s has none', kind => {
    const block = defaultProjectionBlock(kind)
    expect(block.length).toBeGreaterThan(0)
    expect(isProjectionPosition(block, kind)).toBe(false)
    expect(neverHadPosition(block, kind)).toBe(true)
  })

  it('no block at all is no position for any kind', () => {
    for (const kind of ['point', 'line', 'circle']) {
      expect(isProjectionPosition(undefined, kind)).toBe(false)
      expect(neverHadPosition(undefined, kind)).toBe(true)
      expect(neverHadPosition([], kind)).toBe(true)
    }
  })

  it('a block of another kind cannot be drawn but proves the projection once resolved', () => {
    expect(isProjectionPosition([3, 4], 'line')).toBe(false)
    expect(neverHadPosition([3, 4], 'line')).toBe(false)
  })
})

describe('neverHadCast', () => {
  it('is true only with no cast row, no member and nothing excluded', () => {
    expect(neverHadCast({})).toBe(true)
    expect(neverHadCast({ cast: {}, members: {}, excluded: [] })).toBe(true)
    // Documents older than the cast store the member map alone.
    expect(neverHadCast({ members: { t: 'p.1' } })).toBe(false)
    expect(neverHadCast({ cast: { t: { kind: 'line', params: [0, 0, 1, 1] } } })).toBe(false)
    // A row nothing can draw was still written by a solve that resolved.
    expect(neverHadCast({ cast: { t: { kind: '', params: [] } } })).toBe(false)
    expect(neverHadCast({ excluded: ['t'] })).toBe(false)
  })
})
