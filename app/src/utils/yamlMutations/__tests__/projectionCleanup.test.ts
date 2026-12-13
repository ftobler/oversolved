// The cleanup command removes projections the solve flagged. A live face
// projection is flagged while its face is transiently unresolved, but removing
// it would delete the constraint and its wire for good; only the user's explicit
// delete freezes it. A dormant face with nothing cast is different: it holds no
// geometry and has no member to click, so the cleanup removes it and every
// constraint that still names one of its member ids. A single-edge projection
// stays eligible either way.

import { describe, it, expect } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { applyRemoveDanglingContent, hasDanglingContentInDoc } from '../solveResult'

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
      entities: [{ id: 'p1', kind: 'point' }],
      initial: { p1: [0, 0] },
      constraints: [
        { id: FACE, kind: 'projection', source: '?face', members: { 'u|e_aaaa': MEMBER } },
        { id: EDGE, kind: 'projection', target: '$p1', source: '?edge;line' },
        { id: EMPTY, kind: 'projection', source: '?face;flatface' },
      ],
    }],
  } as unknown as PartDoc
}

function constraints(d: PartDoc): string[] {
  const feature = d.features?.[0]
  if (feature?.kind !== 'sketch') throw new Error('no sketch')
  return (feature.constraints ?? []).map(c => c.id)
}

function sketchOf(d: PartDoc) {
  const feature = d.features?.[0]
  if (feature?.kind !== 'sketch') throw new Error('no sketch')
  return feature
}

describe('cleanup and a live face projection', () => {
  it('keeps a targetless projection even when its member map is empty', () => {
    const d = doc()
    applyRemoveDanglingContent(d, { sk1: { projections: [FACE, EDGE, EMPTY], constraints: [] } })
    // A targetless projection is the live face form, whether its map is empty
    // after every member was excluded or because it has not solved yet.
    expect(constraints(d)).toEqual([FACE, EMPTY])
  })

  it('does not report a kept face projection as removable', () => {
    expect(hasDanglingContentInDoc(doc(), { sk1: { projections: [FACE], constraints: [] } })).toBe(false)
    expect(hasDanglingContentInDoc(doc(), { sk1: { projections: [EDGE], constraints: [] } })).toBe(true)
    expect(hasDanglingContentInDoc(doc(), { sk1: { projections: [EMPTY], constraints: [] } })).toBe(false)
  })

  it('removes a dormant face with nothing cast and a dormant single edge', () => {
    const d = doc()
    const feature = sketchOf(d)
    feature.constraints![0].dormant = true
    feature.constraints![1].dormant = true
    const plan = { sk1: { projections: [FACE, EDGE], constraints: [] } }
    expect(hasDanglingContentInDoc(d, plan)).toBe(true)
    applyRemoveDanglingContent(d, plan)
    // The uncast dormant face is dead (no geometry, no member to click); the
    // dormant single edge stays a flagged row. The live empty face stays.
    expect(constraints(d)).toEqual([EMPTY])
    expect(feature.entities).toEqual([{ id: 'p1', kind: 'point' }])
    expect(feature.initial).toEqual({ p1: [0, 0] })
  })

  it('keeps a dormant face that still holds a usable cast row', () => {
    const d = doc()
    const feature = sketchOf(d)
    feature.constraints![0].dormant = true
    feature.constraints![0].cast = { 'u|e_aaaa': { kind: 'line', params: [0, 0, 5, 0] } }
    const plan = { sk1: { projections: [FACE], constraints: [] } }
    expect(hasDanglingContentInDoc(d, plan)).toBe(false)
    applyRemoveDanglingContent(d, plan)
    expect(constraints(d)).toContain(FACE)
  })

  it('a cast row for an excluded member does not keep a dormant face', () => {
    const d = doc()
    const feature = sketchOf(d)
    feature.constraints![0].dormant = true
    feature.constraints![0].excluded = ['u|e_aaaa']
    feature.constraints![0].cast = { 'u|e_aaaa': { kind: 'line', params: [0, 0, 5, 0] } }
    const plan = { sk1: { projections: [FACE], constraints: [] } }
    expect(hasDanglingContentInDoc(d, plan)).toBe(true)
    applyRemoveDanglingContent(d, plan)
    expect(constraints(d)).not.toContain(FACE)
  })

  it('drops constraints naming a removed member id, driven and held included', () => {
    const d = doc()
    const feature = sketchOf(d)
    feature.constraints![0].dormant = true
    feature.constraints!.push(
      { id: 'c_member', kind: 'coincident', a: '$p1xy', b: `$${MEMBER}` },
      { id: 'c_member_point', kind: 'coincident', a: '$p1xy', b: `$${MEMBER}start` },
      { id: 'c_member_driven', kind: 'line_distance', a: `$${MEMBER}`, b: '$p1xy', value: 3, driven: true },
      { id: 'c_member_held', kind: 'horizontal', a: `$${MEMBER}`, b: '$p1xy', hold: true },
      { id: 'c_keep', kind: 'vertical', target: '$p1' },
    )
    const plan = { sk1: { projections: [FACE], constraints: [] } }
    applyRemoveDanglingContent(d, plan)
    expect(constraints(d)).toEqual([EDGE, EMPTY, 'c_keep'])
  })

  it('drops constraints naming a removed target entity, driven and held included', () => {
    const d = doc()
    const feature = sketchOf(d)
    feature.entities = [{ id: 'p1', kind: 'point' }, { id: 'p2', kind: 'point' }]
    feature.initial = { p1: [0, 0], p2: [4, 4] }
    feature.constraints!.push(
      { id: 'c_target', kind: 'coincident', a: '$p1start', b: '$p1end' },
      { id: 'c_target_driven', kind: 'length', target: '$p1', value: 3, driven: true },
      { id: 'c_target_held', kind: 'parallel', a: '$p1', b: '$p1', hold: true },
      { id: 'c_keep', kind: 'vertical', target: '$p2' },
    )
    const plan = { sk1: { projections: [EDGE], constraints: [] } }
    applyRemoveDanglingContent(d, plan)
    expect(constraints(d)).toEqual([FACE, EMPTY, 'c_keep'])
  })

  it('sweeps an n-ary refs row that names a removed member', () => {
    const d = doc()
    const feature = sketchOf(d)
    feature.constraints![0].dormant = true
    feature.constraints!.push(
      { id: 'c_ngon', kind: 'equal_length', refs: [`$${MEMBER}`, '$p1'] },
      { id: 'c_keep', kind: 'vertical', target: '$p1' },
    )
    applyRemoveDanglingContent(d, { sk1: { projections: [FACE], constraints: [] } })
    expect(constraints(d)).toEqual([EDGE, EMPTY, 'c_keep'])
  })

  it('a driven dimension is never swept by the superfluous cleanup', () => {
    const d = doc()
    const feature = d.features?.[0]
    if (feature?.kind !== 'sketch') throw new Error('no sketch')
    feature.constraints?.push({ id: 'c_ref', kind: 'length', target: '$p1', value: 2, driven: true })
    const plan = { sk1: { projections: [], constraints: ['c_ref'] } }
    expect(hasDanglingContentInDoc(d, plan)).toBe(false)
    applyRemoveDanglingContent(d, plan)
    expect(constraints(d)).toContain('c_ref')
  })

  it('a held row survives the cleanup and never makes a dead undo entry', () => {
    // The trap: a held row is flagged superfluous by the same solve as an
    // unheld one. Sweeping it would delete the constraint the user added on
    // purpose, and an all-held plan would push a no-op undo entry.
    const d = doc()
    const feature = d.features?.[0]
    if (feature?.kind !== 'sketch') throw new Error('no sketch')
    feature.constraints?.push(
      { id: 'c_held', kind: 'parallel', a: '$p1', b: '$p1', hold: true },
      { id: 'c_spare', kind: 'parallel', a: '$p1', b: '$p1' },
    )
    const heldPlan = { sk1: { projections: [], constraints: ['c_held'] } }
    expect(hasDanglingContentInDoc(d, heldPlan)).toBe(false)
    applyRemoveDanglingContent(d, heldPlan)
    expect(constraints(d)).toContain('c_held')

    const mixedPlan = { sk1: { projections: [], constraints: ['c_held', 'c_spare'] } }
    expect(hasDanglingContentInDoc(d, mixedPlan)).toBe(true)
    applyRemoveDanglingContent(d, mixedPlan)
    expect(constraints(d)).toContain('c_held')
    expect(constraints(d)).not.toContain('c_spare')
  })
})
