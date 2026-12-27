// What the sketch menu's cleanup item offers: the plan one solve implies and
// whether anything in the document would really go. The reducer's side of the
// same rules is part-core `mutations/dangling_tests.rs`, and the two together
// on real solves are kernel/features/__tests__/sketchCleanup.test.ts.

import { describe, it, expect } from 'vitest'
import type { PartConstraint, PartDoc } from '@/types/cad'
import { danglingCleanupPlan, hasDanglingContentInDoc } from '../solveResult'

const FACE = 'proj_face'
const EDGE = 'proj_edge'
const EMPTY = 'proj_empty'
const MEMBER = 'proj_face.aaaaaaaa'

function doc(): PartDoc {
  return {
    version: 7,
    kind: 'part',
    features: [{
      id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'l1', kind: 'line' }],
      initial: { l1: [0, 0, 5, 0] },
      constraints: [
        { id: FACE, kind: 'projection', source: '?face', members: { 'u|e_aaaa': MEMBER } },
        { id: EDGE, kind: 'projection', target: '$l1', source: '?edge;line' },
        { id: EMPTY, kind: 'projection', source: '?face;flatface' },
      ],
    }],
  } as unknown as PartDoc
}

function sketchOf(d: PartDoc) {
  const feature = d.features?.[0]
  if (feature?.kind !== 'sketch') throw new Error('no sketch')
  return feature
}

const offers = (d: PartDoc, projections: string[], constraints: string[] = []) =>
  hasDanglingContentInDoc(d, { sk1: { projections, constraints } })

describe('hasDanglingContentInDoc', () => {
  it('does not offer a live face projection, whether or not it has members', () => {
    expect(offers(doc(), [FACE])).toBe(false)
    expect(offers(doc(), [EMPTY])).toBe(false)
  })

  it('offers a dormant face with nothing cast', () => {
    const d = doc()
    sketchOf(d).constraints![0].dormant = true
    expect(offers(d, [FACE])).toBe(true)
  })

  it('does not offer a dormant face that still holds a usable cast row', () => {
    const d = doc()
    const face = sketchOf(d).constraints![0]
    face.dormant = true
    face.cast = { 'u|e_aaaa': { kind: 'line', params: [0, 0, 5, 0] } }
    expect(offers(d, [FACE])).toBe(false)
    // The solve draws no row for an excluded member, so its cast alone is not
    // geometry the user can see.
    face.excluded = ['u|e_aaaa']
    expect(offers(d, [FACE])).toBe(true)
  })

  it('does not offer a broken projection that has geometry', () => {
    const d = doc()
    sketchOf(d).constraints![1].dormant = true
    expect(offers(d, [EDGE])).toBe(false)
  })

  it('offers a projection without geometry', () => {
    const missing = doc()
    sketchOf(missing).initial = {}
    expect(offers(missing, [EDGE])).toBe(true)
    // The default block an old solve baked is not a position either.
    const zero = doc()
    sketchOf(zero).initial = { l1: [0, 0, 0, 0] }
    expect(offers(zero, [EDGE])).toBe(true)
  })

  it('offers the second projection on an element, never the first', () => {
    const d = doc()
    sketchOf(d).constraints!.push(
      { id: 'proj_again', kind: 'projection', target: '$l1', source: '?edge;line' } as PartConstraint,
    )
    expect(offers(d, [EDGE])).toBe(false)
    expect(offers(d, ['proj_again'])).toBe(true)
  })

  it('does not offer a driven or held constraint a plan names', () => {
    // An all-held plan would otherwise push an undo entry that changes nothing.
    const d = doc()
    sketchOf(d).constraints!.push(
      { id: 'c_driven', kind: 'length', target: '$l1', value: 5, driven: true },
      { id: 'c_held', kind: 'parallel', a: '$l1', b: '$l1', hold: true },
      { id: 'c_spare', kind: 'horizontal', target: '$l1' },
    )
    expect(offers(d, [], ['c_driven', 'c_held'])).toBe(false)
    expect(offers(d, [], ['c_held', 'c_spare'])).toBe(true)
  })

  it('does not offer a named dimension', () => {
    const d = doc()
    sketchOf(d).constraints!.push(
      { id: 'c_named', kind: 'length', target: '$l1', value: 5, name: 'w' },
      { id: 'c_blank', kind: 'length', target: '$l1', value: 5, name: ' ' },
    )
    expect(offers(d, [], ['c_named'])).toBe(false)
    expect(offers(d, [], ['c_blank'])).toBe(true)
  })

  it('does not offer a constraint another one reads, unless both go', () => {
    const d = doc()
    sketchOf(d).entities!.push({ id: 'a1', kind: 'arc', construction: true }, { id: 'p1', kind: 'point' })
    sketchOf(d).constraints!.push(
      { id: 't', kind: 'tangent', a: '$l1', b: '$a1' },
      { id: 'k', kind: 'dock', point: '$p1xy', host: 't' },
      { id: 'c_contact', kind: 'coincident', a: '$l1end', b: '$a1start' },
      { id: 'c_radius', kind: 'radius', target: '$a1', value: 5 },
      { id: 'd', kind: 'point_distance_y', a: '$a1center', b: '$a1end', value: 5 },
    )
    for (const id of ['t', 'c_contact', 'c_radius']) expect(offers(d, [], [id]), id).toBe(false)
    expect(offers(d, [], ['t', 'k'])).toBe(true)
    expect(offers(d, [], ['c_radius', 'd'])).toBe(true)
  })

  it('does not offer a tangent between two profile curves, unless a copy stays', () => {
    const d = doc()
    sketchOf(d).entities!.push({ id: 'c1', kind: 'circle' })
    sketchOf(d).constraints!.push({ id: 't', kind: 'tangent', a: '$l1', b: '$c1' })
    expect(offers(d, [], ['t'])).toBe(false)
    sketchOf(d).constraints!.push({ id: 't_copy', kind: 'tangent', a: '$c1', b: '$l1' })
    expect(offers(d, [], ['t', 't_copy'])).toBe(true)
  })

  it('answers quickly on a sketch with many constraints', () => {
    // Every redundant row is one that has to stay, so none ends the search
    // early. This takes milliseconds; a check of every row against every other
    // grows with the cube of the count. The limit is wide only so that a busy
    // machine cannot fail it.
    const d = doc()
    const sketch = sketchOf(d)
    const unused: string[] = []
    for (let i = 0; i < 200; i++) {
      sketch.entities!.push({ id: `line${i}`, kind: 'line' }, { id: `arc${i}`, kind: 'arc' })
      sketch.constraints!.push(
        { id: `c${i}`, kind: 'coincident', a: `$line${i}end`, b: `$arc${i}start` },
        { id: `t${i}`, kind: 'tangent', a: `$line${i}`, b: `$arc${i}` },
        { id: `r${i}`, kind: 'radius', target: `$arc${i}`, value: 5 },
        { id: `d${i}`, kind: 'point_distance_x', a: `$arc${i}center`, b: `$line${i}end`, value: 5 },
        { id: `h${i}`, kind: 'horizontal', target: `$line${i}` },
      )
      unused.push(`c${i}`, `t${i}`, `r${i}`)
    }
    const start = performance.now()
    expect(offers(d, [], unused)).toBe(false)
    expect(performance.now() - start).toBeLessThan(4000)
  })

  it('does not offer a projected point at the sketch origin', () => {
    const d = doc()
    const sketch = sketchOf(d)
    sketch.entities = [{ id: 'l1', kind: 'point' }]
    sketch.initial = { l1: [0, 0] }
    expect(offers(d, [EDGE])).toBe(false)
  })

  it('does not offer what is no longer in the document', () => {
    expect(offers(doc(), ['proj_gone'], ['c_gone'])).toBe(false)
  })
})

describe('danglingCleanupPlan', () => {
  it('names the redundant and the unusable constraints', () => {
    expect(danglingCleanupPlan({
      projection_errors: [EDGE],
      constraints: { c_spare: { superfluous: true }, c_drives: {} },
      dropped_constraints: [{ id: 'c_dead' }],
    })).toEqual({ projections: [EDGE], constraints: ['c_spare', 'c_dead'] })
  })

  it('leaves out a group the solve used in part and a dimension at an extreme', () => {
    expect(danglingCleanupPlan({
      constraints: { c_extreme: { superfluous: true, at_extreme: true } },
      dropped_constraints: [{ id: 'g', partial: true }],
    })).toEqual({ projections: [], constraints: [] })
  })
})
