// The bore uuids a threaded hole reports for the viewport to shade: the bore
// itself, or the split pieces the cut left, found by name derivation alone.
// The real-kernel slot case lives in holeThreadReal.test.ts; this pins the
// naming, including a piece that a later site split again.
import { describe, it, expect } from 'vitest'
import { mintFaceUuid, mintPieceUuid } from '../../constructionName'
import { wallFamily as boreFamily } from '../markCarry'

const child = (parent: string, i: number) => mintPieceUuid(parent, `u_${i}`)
const BORE = mintFaceUuid('bore')
const OTHERS = ['u_top', 'u_floor', 'u_side']

describe('boreFamily', () => {
  it('is the bore alone when it survived whole', () => {
    expect(boreFamily(BORE, new Set([BORE, ...OTHERS]))).toEqual([BORE])
  })

  it('is every split piece when the bore crossed a gap', () => {
    const pieces = [child(BORE, 0), child(BORE, 1)]
    expect(boreFamily(BORE, new Set([...pieces, ...OTHERS])).sort()).toEqual([...pieces].sort())
  })

  it('follows a piece that was split again, even though that piece is gone', () => {
    const c0 = child(BORE, 0)
    const c1 = child(BORE, 1)
    const grandchildren = [child(c0, 0), child(c0, 1)]
    // c0 itself is absent: a later site of the same hole split it.
    const present = new Set([c1, ...grandchildren, ...OTHERS])
    expect(boreFamily(BORE, present).sort()).toEqual([c1, ...grandchildren].sort())
  })

  it('finds every piece however many there are and however often they were cut', () => {
    const many = Array.from({ length: 40 }, (_, i) => child(BORE, i))
    expect(boreFamily(BORE, new Set([...many, ...OTHERS]))).toEqual(many)
    const deep = [1, 2, 3, 4, 5].reduce(child, BORE)
    expect(boreFamily(BORE, new Set([deep, ...OTHERS]))).toEqual([deep])
  })

  it('is empty when no piece of the bore survived', () => {
    expect(boreFamily(BORE, new Set(OTHERS))).toEqual([])
  })
})
