import { describe, it, expect } from 'vitest'
import { chooseCapCandidate, readCapPick, type NamedElement, type PickNeed } from '../queryCapHandoff'
import { areaCapSide, capRegionDigest, copiedCapSides, movedCapSides, readCapSide, splitCapSides, withoutArea } from '../capSideTags'
import { AmbiguousQueryError, capSideToken, constructionUuidToken } from '../query'

const END = capSideToken('ex1', 'end')
const net = (...ids: string[]): string[] => ids.map((id) => `@sk1/${id}`)
const face = (eid: string, side: string, ids: string[], z = 10): NamedElement => ({
  eid, element: { type: 'flatface', origin: [0, 0, z], normal: [0, 0, 1] }, tokens: new Set(['@ex1', side, ...net(...ids)]),
})
const edge = (eid: string, side: string, ids: string[]): NamedElement => ({
  eid, element: { type: 'straightedge' }, tokens: new Set(['@ex1', side, ...net(...ids)]),
})
const pick = (side: string, ids: string[]): NonNullable<ReturnType<typeof readCapPick>> =>
  readCapPick([constructionUuidToken('u_dead'), '@ex1', side, ...net(...ids)])!
const choose = (p: ReturnType<typeof pick>, type: string, named: NamedElement[], need: PickNeed = 'element'): string | null =>
  chooseCapCandidate(p, type, named, need)?.eid ?? null

describe('cap side tags', () => {
  it('read back what each step wrote, whatever the order', () => {
    const area = areaCapSide(END, net('a', 'hole', 'low'), net('a', 'low'), new Set(net('low')))
    const [token] = splitCapSides(movedCapSides(copiedCapSides([area], 'lp1', '2:-1'), 'mf1'))
    const read = readCapSide(token)
    expect(read.face).toBe('@ex1/cap|end|copy.lp1.2:-1')
    expect(read.moved).toBe('moved.mf1')
    expect(read.split).toBe(true)
    expect(read.area?.shared.size).toBe(1)
    expect(read.area?.outer).toBe(capRegionDigest(net('low', 'a')))
    expect(read.area?.region).toBe(capRegionDigest(net('low', 'hole', 'a')))
    expect(withoutArea(area)).toBe(END)
    // A piece of a piece is a piece.
    expect(splitCapSides([token])).toEqual([token])
  })

  it('leave every other token alone', () => {
    expect(copiedCapSides(['@sk1/a', END], 'lp1', 1)).toEqual(['@sk1/a', `${END}|copy.lp1.1`])
  })
})

describe('chooseCapCandidate', () => {
  const shared = new Set(net('low', 'high', 'mid'))
  const leftIds = ['al', 'high', 'low', 'mid']
  const rightIds = ['br', 'high', 'low', 'mid']
  const areaOf = (outer: string[], ...holes: string[]): string =>
    areaCapSide(END, net(...outer, ...holes), net(...outer), shared)
  const left = areaOf(leftIds)

  it('refuses the neighbour that shares most entities but none of the picked area\'s own', () => {
    expect(choose(pick(left, leftIds), 'flatface', [face('right', END, rightIds)])).toBeNull()
  })

  it('takes the area itself under its new name', () => {
    expect(choose(pick(left, leftIds), 'flatface', [face('left', END, leftIds)])).toBe('left')
    expect(choose(pick(left, leftIds), 'flatface', [face('left', END, ['al', 'high', 'low2', 'mid'])])).toBe('left')
  })

  it('needs more than half of a region pick, not of a sole cap\'s pick', () => {
    const ids = ['a', 'b', 'c', 'd']
    const candidates = [face('x', END, ['a', 'b', 'x', 'y'])]
    expect(choose(pick(areaCapSide(END, net(...ids), net(...ids), new Set()), ids), 'flatface', candidates)).toBeNull()
    expect(choose(pick(END, ids), 'flatface', candidates)).toBe('x')
  })

  it('a rim of one of several areas comes back only with its own area', () => {
    const right = areaOf(rightIds)
    // Also on a line that bounded no other area when it was picked: another one
    // can be drawn on it since.
    for (const line of ['low', 'al']) {
      const rim = pick(left, [line])
      expect(choose(rim, 'edge', [edge('e', END, [line]), face('left', END, leftIds)])).toBe('e')
      expect(choose(rim, 'edge', [edge('e', END, [line]), face('new', END, [line, 'q'])])).toBeNull()
      expect(choose(rim, 'edge', [edge('l', left, [line]), edge('r', right, [line])])).toBe('l')
      expect(choose(rim, 'edge', [edge('r', right, [line])])).toBeNull()
    }
  })

  it('a hole does not make it another area', () => {
    const holed = areaOf(leftIds, 'hole')
    expect(choose(pick(left, ['low']), 'edge', [edge('e', holed, ['low'])])).toBe('e')
    expect(choose(pick(holed, ['low']), 'edge', [edge('e', left, ['low'])])).toBe('e')
    for (const cap of [leftIds, [...leftIds, 'hole']]) {
      expect(choose(pick(holed, ['low']), 'edge', [edge('e', END, ['low']), face('c', END, cap)])).toBe('e')
    }
  })

  it('every cap an edge lies on has to be the picked area', () => {
    const [own, others] = [left, areaOf(rightIds)].map((t) => t.replace('ex1', 'ex0'))
    const both = (side: string): NamedElement => ({ ...edge('e', left, ['low']), tokens: new Set(['@ex1', left, side, ...net('low')]) })
    const dead = readCapPick([constructionUuidToken('u_dead'), '@ex1', left, own, ...net('low')])!
    expect(choose(dead, 'edge', [both(own)])).toBe('e')
    expect(choose(dead, 'edge', [both(others)])).toBeNull()
  })

  it('a copy never answers for another copy, not even for its plane', () => {
    const second = face('second', `${END}|copy.lp1.1`, ['a'])
    for (const need of ['element', 'plane'] as const) {
      expect(choose(pick(`${END}|copy.lp1.2`, ['a']), 'flatface', [second], need)).toBeNull()
      expect(choose(pick(END, ['a']), 'flatface', [second], need)).toBeNull()
    }
  })

  it('a lone piece gives its plane, never itself', () => {
    const one = [face('one', END, ['a'])]
    const piece = pick(`${END}|split`, ['a'])
    expect(choose(piece, 'flatface', one)).toBeNull()
    expect(choose(piece, 'flatface', one, 'plane')).toBe('one')
    expect(choose(pick(END, ['a']), 'flatface', [face('left', `${END}|split`, ['a'])])).toBeNull()
  })

  it('a piece of a rim answers for nothing, and nothing for it', () => {
    const [whole, piece] = [edge('whole', END, ['a']), edge('piece', `${END}|split`, ['a'])]
    expect(choose(pick(END, ['a']), 'edge', [whole])).toBe('whole')
    expect(choose(pick(`${END}|split`, ['a']), 'edge', [whole])).toBeNull()
    expect(choose(pick(`${END}|split`, ['a']), 'edge', [piece])).toBeNull()
    expect(choose(pick(END, ['a']), 'edge', [piece])).toBeNull()
  })

  it('a moved cap makes the plane uncertain for every other cap of the side', () => {
    const moved = face('moved', `${END}|moved.mf1`, ['a'], 13)
    const stayed = face('stayed', END, ['b'])
    expect(choose(pick(END, ['c']), 'flatface', [moved, stayed], 'plane')).toBeNull()
    expect(choose(pick(END, ['c']), 'flatface', [moved], 'plane')).toBeNull()
    expect(choose(pick(END, ['c']), 'flatface', [stayed], 'plane')).toBe('stayed')
    // The closest match moved away: the runner-up is not the picked face.
    expect(choose(pick(END, ['a', 'c', 'b']), 'flatface', [face('m', `${END}|moved.mf1`, ['a', 'c'], 13), stayed])).toBeNull()
  })

  it('ties: red for the face, the common plane for a plane', () => {
    const two = [face('x', END, ['a', 'x']), face('y', END, ['a', 'y'])]
    expect(() => choose(pick(END, ['a', 'b']), 'flatface', two)).toThrow(AmbiguousQueryError)
    expect(choose(pick(END, ['a', 'b']), 'flatface', two, 'plane')).toBe('x')
  })
})
