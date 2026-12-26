// The end tokens of a trimmed edge pick and the stand-ins they are read from.
import { describe, it, expect } from 'vitest'
import { copiedLineage, standsFor, withStandIns } from '../capSideTags'
import { mintCopyUuid, mintPieceUuid } from '../constructionName'
import { Repository, edgeEndToken, lineageTokens, makeAncestryQuery, sharesAnEnd } from '../query'
import { edgeQueryIndex, madeByToken, standInToken, withoutEdgeEnds } from '../queryWire'
import { sourceOf } from '../occ/edgeEnds'

const start = (face: string): string => edgeEndToken('0', face)
const stop = (face: string): string => edgeEndToken('1', face)

describe('sharesAnEnd', () => {
  it.each<[string, string[], string[], boolean]>([
    ['the same ends', [start('a'), stop('b')], [start('a'), stop('b')], true],
    ['one end changed', [start('a'), stop('b')], [start('a'), stop('c')], true],
    ['both ends changed', [start('a'), stop('b')], [start('c'), stop('d')], false],
    ['the same face at the other end', [start('a'), stop('b')], [start('b'), stop('c')], false],
    ['one of the faces of a corner', [start('a'), start('x')], [start('x')], true],
    ['a whole edge picked', [], [start('a'), stop('b')], true],
    ['a whole edge now', [start('a')], [], true],
    ['no end known on both', [start('a')], [stop('b')], true],
  ])('%s', (_, picked, live, expected) => {
    expect(sharesAnEnd(picked, live)).toBe(expected)
  })
})

describe('what a face stands for', () => {
  it('is itself, whole, or its cap side without areas and moves', () => {
    expect(standsFor('u_a')).toEqual(['u_a'])
    expect(standsFor(mintPieceUuid(mintPieceUuid('u_a', 'k'), 'l'))).toEqual(['u_a'])
    expect(standsFor('u_c', ['@ex1/cap|end|area.12.34|split|moved.mv1'])).toEqual(['@ex1/cap|end'])
  })

  it('is what it replaced, and never reaches a query', () => {
    const tokens = withStandIns(['@sk1/l1', standInToken('u_old')], ['u_a', 'u_b', 'u_a'])
    expect(standsFor('u_blend', tokens)).toEqual(['u_a', 'u_b'])
    expect(lineageTokens(tokens, null, null)).toEqual(['@sk1/l1'])
    expect(lineageTokens([standInToken('u_a')], null, ['@sk1/l9'])).toEqual(['@sk1/l9'])
  })

  it('is the copy of that on a copy', () => {
    const pathOf = (uuid: string): string => `${uuid}|array|cp1|1`
    const copy = copiedLineage([standInToken('u_a'), standInToken('@ex1/cap|end')], pathOf, 'cp1', 1)
    expect(standsFor('u_blend', copy)).toEqual([mintCopyUuid('u_a', pathOf), '@ex1/cap|end|copy.cp1.1'])
  })
})

describe('what made a face', () => {
  it('is its feature and its sketches', () => {
    const names = {
      created_by: 'ex1', face_owner: { u_wall: 'cu1' },
      face_ancestry: { u_front: ['@sk1/l1'], u_top: ['@ex1/cap|end'], u_wall: ['@sk1/l2'] },
      face_cap_ancestry: { u_top: ['@sk1/l1', '@sk1/l3'] },
    }
    expect(sourceOf(names, 'u_top')).toBe(sourceOf(names, 'u_front'))
    expect(sourceOf(names, 'u_wall')).not.toBe(sourceOf(names, 'u_front'))
  })

  // Plate and pocket from one sketch: on a copy only the original's feature tells.
  it('stays apart on a copy that owns every face', () => {
    const names = {
      created_by: 'cp1', face_owner: { u_front: 'cp1', u_wall: 'cp1' },
      face_ancestry: { u_front: ['@sk1/l1', madeByToken('')], u_wall: ['@sk1/l2', madeByToken('cu1')] },
    }
    expect(sourceOf(names, 'u_wall')).not.toBe(sourceOf(names, 'u_front'))
    expect(lineageTokens(names.face_ancestry.u_wall, null, null)).toEqual(['@sk1/l2'])
  })
})

describe('withoutEdgeEnds', () => {
  it('drops the ends and keeps every other string as it is', () => {
    const q = makeAncestryQuery(['@u|e_1', '@ex1', '@cls_zp'], 'straightedge')
    expect(withoutEdgeEnds(makeAncestryQuery(['@u|e_1', '@ex1', start('a'), '@cls_zp'], 'straightedge'))).toBe(q)
    for (const same of [q, '@ex1/end|0|a', '?zz;end|', '']) expect(withoutEdgeEnds(same)).toBe(same)
  })

  it('finds an edge whose ends changed, and no other one', () => {
    const at = (uuid: string, ...ends: string[]): string => makeAncestryQuery([`@u|${uuid}`, '@ex1', ...ends], 'straightedge')
    const live = [at('e_1'), at('e_2', start('a'))]
    expect(edgeQueryIndex(live, at('e_2', start('b')))).toBe(1)
    expect(edgeQueryIndex(live, at('e_1', start('b')))).toBe(0)
    expect(edgeQueryIndex(live, at('e_3', start('a')))).toBe(-1)
  })
})

describe('the resolver', () => {
  const lineage = ['@ex1', '@body_ex1', '@sk1/l1']
  const pick = (...ends: string[]): string => makeAncestryQuery(['@u|e_1', ...lineage, ...ends], 'straightedge')
  const edge = { type: 'straightedge', ends: [start('a'), stop('b')] }
  const repo = new Repository()
  repo.registerAncestor(lineage, edge, 'e_1')

  it('takes the edge while one end is the same, or the pick says nothing', () => {
    for (const q of [pick(), pick(start('a'), stop('z'))]) {
      expect(repo.query(q)).toBe(edge)
      expect(repo.queryAll(q)).toEqual([edge])
    }
  })

  it('misses when neither is, on every tier', () => {
    const q = pick(start('y'), stop('z'))
    expect(repo.query(q)).toBeNull()
    expect(repo._lastTier).toBe('miss')
    expect(repo.queryAll(q)).toEqual([])
  })
})
