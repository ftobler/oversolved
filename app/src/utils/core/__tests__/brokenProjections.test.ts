// What the open sketch editor marks as broken: the elements and the
// sentence, taken from the solve's own dormancy report.
import { describe, it, expect } from 'vitest'
import { brokenProjections } from '@/utils/core/brokenProjections'
import type { PartFeature, SketchFeature } from '@/types/cad'

const sketch = {
  id: 'sk1', kind: 'sketch',
  entities: [{ id: 'l1', kind: 'line' }],
  constraints: [
    { id: 'c_edge', kind: 'projection', target: '$l1', source: '?edge' },
    { id: 'c_second', kind: 'projection', target: '$l1', source: '?other' },
    {
      id: 'c_face', kind: 'projection', source: '?face',
      members: { t1: 'c_face.a', t2: 'c_face.b' }, excluded: ['t2'],
    },
    { id: 'c_sketch', kind: 'projection', target: '$l2', source: '@sk0/l9' },
  ],
} as unknown as SketchFeature

describe('brokenProjections', () => {
  it('names the element of a projection whose source is gone', () => {
    const [broken, ...rest] = brokenProjections(sketch, { projection_dormant: ['c_edge'] })
    expect(rest).toEqual([])
    expect(broken.entityIds).toEqual(['l1'])
    expect(broken.message).toBe('Projection 1: source cannot be found. The geometry stays where it was.')
  })

  it('says "gone" only when the document no longer holds the source feature', () => {
    const report = { projection_dormant: ['c_sketch'] }
    const says = (...features: unknown[]) =>
      brokenProjections(sketch, report, [...features, sketch] as PartFeature[])[0].message
    expect(says()).toBe('Projection 4: source is gone. The geometry stays where it was.')
    expect(says({ id: 'sk0', kind: 'sketch', suppressed: true }))
      .toBe('Projection 4: source cannot be found. The geometry stays where it was.')
  })

  it('covers every member of a face outline the user kept', () => {
    const [broken] = brokenProjections(sketch, { projection_dormant: ['c_face'] })
    expect(broken.entityIds).toEqual(['c_face.a'])
    expect(broken.message).toContain('Projection 3')
    expect(broken.message).not.toContain('c_face')
  })

  it('does not claim a place for one that has no geometry', () => {
    const [broken] = brokenProjections(sketch, {
      projection_dormant: ['c_edge'], projection_unpositioned: ['c_edge'],
    })
    expect(broken.message).toBe('Projection 1: source cannot be found. It has no geometry.')
  })

  it('leaves a refused second projection alone, and everything once the source is back', () => {
    // The refused row is a projection error but never dormant.
    const refused = { projection_errors: ['c_second'], projection_dormant: [] }
    expect(brokenProjections(sketch, refused)).toEqual([])
    expect(brokenProjections(sketch, {})).toEqual([])
    expect(brokenProjections(undefined, { projection_dormant: ['c_edge'] })).toEqual([])
  })
})
