// The cleanup command removes projections the solve flagged. A live face
// projection is flagged while its face is transiently unresolved, but removing
// it would delete the constraint and its wire for good; only the user's explicit
// delete freezes it. A single-edge projection stays eligible.

import { describe, it, expect } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { applyRemoveDanglingContent, hasDanglingContentInDoc } from '../solveResult'

const FACE = 'proj_face'
const EDGE = 'proj_edge'
const EMPTY = 'proj_empty'

function doc(): PartDoc {
  return {
    version: 7,
    kind: 'part',
    features: [{
      id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'p1', kind: 'point' }],
      initial: { p1: [0, 0] },
      constraints: [
        { id: FACE, kind: 'projection', source: '?face', members: { 'u|e_aaaa': 'proj_face.aaaaaaaa' } },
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

  it('treats a dormant projection by kind, not by the flag', () => {
    const d = doc()
    const feature = d.features?.[0]
    if (feature?.kind !== 'sketch') throw new Error('no sketch')
    feature.constraints![0].dormant = true
    feature.constraints![1].dormant = true
    const plan = { sk1: { projections: [FACE, EDGE], constraints: [] } }
    expect(hasDanglingContentInDoc(d, plan)).toBe(true)
    applyRemoveDanglingContent(d, plan)
    // A dormant face is still the protected targetless form; a dormant single
    // edge is still a dangling row, and deleting it leaves its entity free.
    expect(constraints(d)).toEqual([FACE, EMPTY])
    expect(feature.entities).toEqual([{ id: 'p1', kind: 'point' }])
    expect(feature.initial).toEqual({ p1: [0, 0] })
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
