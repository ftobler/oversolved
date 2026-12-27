// Which projection sources the document no longer holds, and which one solve
// only failed to find. Only the first may cost the user a row, so every unclear
// query has to read as "not gone".
import { describe, it, expect } from 'vitest'
import { makeAncestryQuery } from '@/kernel/query'
import type { PartFeature, SketchFeature } from '@/types/cad'
import { namedFeaturesBuilt, projectionSourceGone } from '../projectionSourceGone'

const sketch = {
  id: 'skP', kind: 'sketch',
  entities: [{ id: 'l1', kind: 'line' }],
  constraints: [{ id: 'p_face', kind: 'projection', source: '?face' }],
} as unknown as SketchFeature

const features = (...ids: string[]) => [...ids.map(id => ({ id, kind: 'extrude' })), sketch] as unknown as PartFeature[]
const edge = (...tokens: string[]) => makeAncestryQuery(['@u|e_1', ...tokens], 'straightedge')
const boxEdge = edge('@ex1', '@body_ex1', '@sk1/l0', '@cls_top')

describe('projectionSourceGone', () => {
  it('is true once the feature that made the element or its body is deleted', () => {
    expect(projectionSourceGone(features('sk1', 'ex1'), sketch, boxEdge)).toBe(false)
    expect(projectionSourceGone(features('sk1'), sketch, boxEdge)).toBe(true)
    // A fillet's edge on the box: either one takes it along.
    const filletEdge = edge('@fi1', '@body_ex1', '@sk1/l0')
    expect(projectionSourceGone(features('sk1', 'ex1', 'fi1'), sketch, filletEdge)).toBe(false)
    expect(projectionSourceGone(features('sk1', 'ex1'), sketch, filletEdge)).toBe(true)
    expect(projectionSourceGone(features('sk1', 'fi1'), sketch, filletEdge)).toBe(true)
  })

  it('does not count lineage the document may never have had', () => {
    // A derived part keeps the profile tokens of its own document.
    const derived = edge('@dv1', '@body_dv1_origin_body_ex9', '@sk9/l0')
    expect(projectionSourceGone(features('dv1'), sketch, derived)).toBe(false)
    expect(projectionSourceGone(features(), sketch, derived)).toBe(true)
    // A box whose profile sketch was deleted is still there, and red.
    expect(projectionSourceGone(features('ex1'), sketch, boxEdge)).toBe(false)
  })

  it('reads a sketch source and a sketch area by the sketches they name', () => {
    expect(projectionSourceGone(features('sk1'), sketch, '@sk1/l0/start')).toBe(false)
    expect(projectionSourceGone(features(), sketch, '@sk1/l0/start')).toBe(true)
    const area = makeAncestryQuery(['@sk1/a', '@sk2/b'], 'surface')
    expect(projectionSourceGone(features('sk2'), sketch, area)).toBe(false)
    expect(projectionSourceGone(features(), sketch, area)).toBe(true)
  })

  it('reads a local source by the rows of its own sketch', () => {
    const gone = (source: string) => projectionSourceGone(features(), sketch, source)
    expect(gone('$l1')).toBe(false)
    expect(gone('$l1end')).toBe(false)
    expect(gone('$p_face.0a1b2c3d')).toBe(false)
    expect(gone('$l2')).toBe(true)
  })

  it.each([
    undefined, '', '?gone', '@builtin_origin', '@builtin_plane_front',
    makeAncestryQuery(['@u|e_1'], 'flatface'), makeAncestryQuery(['@u|e_1', '@cls_top']),
  ])('says no when %s names no feature', source => {
    expect(projectionSourceGone(features(), sketch, source)).toBe(false)
  })
})

describe('namedFeaturesBuilt', () => {
  const filletEdge = edge('@fi1', '@body_ex1', '@sk1/l0')
  const built = (status?: string) => namedFeaturesBuilt(
    features('sk1', 'ex1'), filletEdge,
    { sk1: { status: 'underconstrained' }, ...(status !== undefined && { ex1: { status } }) },
  )

  it('is false while a feature the query still finds was not built', () => {
    expect(built('ok')).toBe(true)
    for (const status of ['exception', 'suppressed', 'needs_pick', undefined]) expect(built(status)).toBe(false)
  })
})
