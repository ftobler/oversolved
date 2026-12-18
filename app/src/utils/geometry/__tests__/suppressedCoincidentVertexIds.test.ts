import { describe, it, expect } from 'vitest'
import { coincidentVertexStandIns, suppressedCoincidentVertexIds } from '@/utils/geometry/dragLogic'

describe('suppressedCoincidentVertexIds', () => {
  const fid = 'feat1'

  it('suppresses nothing when there are no coincident constraints', () => {
    expect(suppressedCoincidentVertexIds([], fid).size).toBe(0)
    const constraints = [{ kind: 'horizontal', a: '$lineAend', b: '$lineBstart' }]
    expect(suppressedCoincidentVertexIds(constraints, fid).size).toBe(0)
  })

  it('keeps the smaller composite id and suppresses the partner', () => {
    const constraints = [{ kind: 'coincident', a: '$lineBstart', b: '$lineAend' }]
    const s = suppressedCoincidentVertexIds(constraints, fid)
    // lineA:end < lineB:start lexicographically, so lineA:end is the kept leader.
    expect(s.has('vertex:feat1:lineB:start')).toBe(true)
    expect(s.has('vertex:feat1:lineA:end')).toBe(false)
    expect(s.size).toBe(1)
  })

  it('collapses a transitive chain to a single leader', () => {
    const constraints = [
      { kind: 'coincident', a: '$lineAend', b: '$lineBstart' },
      { kind: 'coincident', a: '$lineBstart', b: '$lineCcenter' },
    ]
    const s = suppressedCoincidentVertexIds(constraints, fid)
    // Leader is the smallest id (lineA:end); the other two are hidden.
    expect(s.has('vertex:feat1:lineA:end')).toBe(false)
    expect(s.has('vertex:feat1:lineB:start')).toBe(true)
    expect(s.has('vertex:feat1:lineC:center')).toBe(true)
    expect(s.size).toBe(2)
  })

  it('is order independent (leader is always the smallest id)', () => {
    const a = suppressedCoincidentVertexIds(
      [{ kind: 'coincident', a: '$lineAend', b: '$lineBstart' }], fid)
    const b = suppressedCoincidentVertexIds(
      [{ kind: 'coincident', a: '$lineBstart', b: '$lineAend' }], fid)
    expect([...a].sort()).toEqual([...b].sort())
  })

  it('does not merge a point that is only coincident with a builtin (non-local) ref', () => {
    // Overlap-without-a-two-point-constraint must stay two points.
    const constraints = [{ kind: 'coincident', a: '$lineAstart', b: '@builtin_origin' }]
    expect(suppressedCoincidentVertexIds(constraints, fid).size).toBe(0)
  })

  it('keeps separate clusters separate', () => {
    const constraints = [
      { kind: 'coincident', a: '$lineAend', b: '$lineBstart' },
      { kind: 'coincident', a: '$lineCend', b: '$lineDstart' },
    ]
    const s = suppressedCoincidentVertexIds(constraints, fid)
    expect(s.has('vertex:feat1:lineB:start')).toBe(true)
    expect(s.has('vertex:feat1:lineD:start')).toBe(true)
    expect(s.size).toBe(2)
  })
})

describe('coincidentVertexStandIns', () => {
  const fid = 'feat1'

  it('maps each drawn leader to the hover keys of the partners it hides', () => {
    const constraints = [
      { kind: 'coincident', a: '$lineBstart', b: '$lineAend' },
      { kind: 'coincident', a: '$lineBstart', b: '$lineCcenter' },
      { kind: 'coincident', a: '$lineXend', b: '$lineYstart' },
    ]
    const standIns = coincidentVertexStandIns(constraints, fid)
    expect([...standIns.keys()].sort()).toEqual(['vertex:feat1:lineA:end', 'vertex:feat1:lineX:end'])
    expect([...standIns.get('vertex:feat1:lineA:end')!].sort()).toEqual(['lineB:start', 'lineC:center'])
    expect(standIns.get('vertex:feat1:lineX:end')).toEqual(['lineY:start'])
  })

  it('a hidden sketch point is listed by its bare id too, as a whole-entity operand names it', () => {
    const standIns = coincidentVertexStandIns([{ kind: 'coincident', a: '$pointBxy', b: '$lineAstart' }], fid)
    expect(standIns.get('vertex:feat1:lineA:start')).toEqual(['pointB:xy', 'pointB'])
  })

  it('agrees with the suppressed set: every hidden partner has exactly one leader', () => {
    const constraints = [
      { kind: 'coincident', a: '$lineAend', b: '$lineBstart' },
      { kind: 'coincident', a: '$lineCend', b: '$lineBstart' },
    ]
    const hidden = [...suppressedCoincidentVertexIds(constraints, fid)]
      .map(id => id.split(':').slice(2).join(':')).sort()
    const covered = [...coincidentVertexStandIns(constraints, fid).values()].flat().sort()
    expect(covered).toEqual(hidden)
  })
})
