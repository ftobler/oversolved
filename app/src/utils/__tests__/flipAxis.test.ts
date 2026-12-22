// The flip axis as data: which mates have one, where it runs, and the shape of
// the mark. That it really is what Flip turns about is proven against the real
// solver in kernel/__tests__/mateFlipAxisReal.test.ts.
import { describe, it, expect } from 'vitest'
import { buildFlipAxisMark, mateFlipAxis } from '@/utils/flipAxis'
import { ASSEMBLY_BUILTIN_ANCHORS, ASSEMBLY_HANDLE, ASSEMBLY_ORIGIN_ID } from '@/utils/assemblyBuiltins'
import type { AnchorTable } from '@/utils/anchorGizmos'
import { dot, normalize, sub } from '@/utils/gizmoMath'
import { MATE_KINDS } from '@/utils/mateKinds'
import type { MateFeatureDef } from '@/types/cad'
import type { Vec3 } from '@/utils/transform3d'

const ANCHORS: AnchorTable = {
  a: { face: { kind: 'plane', point: [0, 0, 0], axis: [0, 0, 1], x_axis: [0, 1, 0] } },
  b: {
    face: { kind: 'plane', point: [1, 2, 3], axis: [0, 0, 1], x_axis: [1, 0, 0] },
    corner: { kind: 'point', point: [4, 5, 6], axis: [0, 0, 1], x_axis: [0, 1, 0] },
    bare: { kind: 'plane', point: [0, 0, 0], axis: [0, 0, 1] },
  },
  [ASSEMBLY_HANDLE]: ASSEMBLY_BUILTIN_ANCHORS,
}

function mate(over: Partial<MateFeatureDef> = {}): MateFeatureDef {
  return { kind: 'fixed', ref_a: { part: 'a', anchor: 'face' }, ref_b: { part: 'b', anchor: 'face' }, ...over }
}

describe('mateFlipAxis', () => {
  it('runs through B\'s anchor along its x axis', () => {
    expect(mateFlipAxis(mate(), ANCHORS)).toEqual({ point: [1, 2, 3], direction: [1, 0, 0], normal: [0, 0, 1] })
  })

  it('exists only for kinds whose roll is authored', () => {
    const drawn = MATE_KINDS.filter(kind => mateFlipAxis(mate({ kind }), ANCHORS) !== null)
    expect(drawn).toEqual(['fixed', 'sliding'])
  })

  it('appears on a hinge once an angle locks it, zero included', () => {
    expect(mateFlipAxis(mate({ kind: 'rotating', angle: 0 }), ANCHORS)).not.toBeNull()
    expect(mateFlipAxis(mate({ kind: 'sliding_rotating', angle: 0 }), ANCHORS)).toBeNull()
  })

  it('takes a borrowed axis at the picked corner', () => {
    const ref_b = { part: 'b', anchor: 'corner', axis_anchor: 'face' }
    expect(mateFlipAxis(mate({ ref_b }), ANCHORS)).toEqual({
      point: [4, 5, 6], direction: [1, 0, 0], normal: [0, 0, 1],
    })
  })

  it('draws nothing for a point without an axis on either side', () => {
    const corner = { part: 'b', anchor: 'corner' }
    const face = { part: 'a', anchor: 'face' }
    expect(mateFlipAxis(mate({ ref_b: corner }), ANCHORS)).toBeNull()
    expect(mateFlipAxis(mate({ ref_a: corner, ref_b: face }), ANCHORS)).toBeNull()
  })

  it('accepts the assembly origin, which stands for a whole frame', () => {
    const ref_b = { part: ASSEMBLY_HANDLE, anchor: ASSEMBLY_ORIGIN_ID }
    expect(mateFlipAxis(mate({ ref_b }), ANCHORS)?.point).toEqual([0, 0, 0])
  })

  it('draws nothing without a mate, a live anchor or an x axis', () => {
    expect(mateFlipAxis(undefined, ANCHORS)).toBeNull()
    expect(mateFlipAxis(mate({ ref_b: { part: '', anchor: '' } }), ANCHORS)).toBeNull()
    expect(mateFlipAxis(mate({ ref_b: { part: 'b', anchor: 'gone' } }), ANCHORS)).toBeNull()
    expect(mateFlipAxis(mate({ ref_b: { part: 'b', anchor: 'bare' } }), ANCHORS)).toBeNull()
  })
})

describe('buildFlipAxisMark', () => {
  const direction = normalize([1, 2, 2])!
  const normal = normalize([2, -2, 1])!

  it('runs the line both ways past the anchor', () => {
    const { line } = buildFlipAxisMark({ direction, normal }, 50, 10)!
    expect(dot(line[0], direction)).toBeCloseTo(-50, 9)
    expect(dot(line[1], direction)).toBeCloseTo(50, 9)
  })

  it('turns the arrow from B\'s axis to its opposite around the line', () => {
    const { line, arc, head } = buildFlipAxisMark({ direction, normal }, 50, 10)!
    const spokes = arc.map(p => sub(p, line[1]))
    for (const s of spokes) {
      expect(Math.hypot(...s)).toBeCloseTo(10, 9)
      expect(dot(s, direction)).toBeCloseTo(0, 9)
    }
    expect(dot(spokes[0], normal)).toBeCloseTo(10, 9)
    expect(dot(spokes[spokes.length - 1], normal)).toBeCloseTo(-10, 9)
    expect(head[1]).toEqual(arc[arc.length - 1])
    // Both barbs trail the tip: they lie on the side the arc came from.
    const travel = sub(arc[arc.length - 1], arc[arc.length - 2])
    expect(dot(sub(head[0], head[1]), travel)).toBeLessThan(0)
    expect(dot(sub(head[2], head[1]), travel)).toBeLessThan(0)
  })

  it('yields nothing when the normal runs along the line', () => {
    const along: Vec3 = [0, 0, 1]
    expect(buildFlipAxisMark({ direction: along, normal: along }, 50, 10)).toBeNull()
  })
})
