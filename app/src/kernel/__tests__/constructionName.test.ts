import { describe, it, expect } from 'vitest'
import {
  FACE_UUID_PREFIX,
  EDGE_UUID_PREFIX,
  VERTEX_UUID_PREFIX,
  SPLIT_EPS,
  sideFacePath,
  capFacePath,
  capRegionKey,
  filletFacePath,
  splitPlaneFacePath,
  importedFacePath,
  importedInstanceFacePath,
  arrayInstancePath,
  mintFaceUuid,
  deriveEdgeUuid,
  deriveVertexUuid,
  deriveCornerFaceUuid,
  mintPieceUuid,
  mintCopyUuid,
  isPieceOf,
  siblingKeys,
  orderSplitChildren,
  type SplitChild,
} from '../constructionName'

// A construction path must be built from symbolic tokens only. This is the
// load-bearing property: no float ever enters a persisted identity.
const FLOAT_RE = /\d+\.\d+/

describe('construction path grammar', () => {
  it('builds symbolic-only paths (no float ever)', () => {
    const paths = [
      sideFacePath('extrude1', 'line3'),
      capFacePath('extrude1', 'start', capRegionKey(['@sk1/l1', '@sk1/l2'])),
      capFacePath('extrude1', 'end', capRegionKey(['@sk1/l1', '@sk1/l2'])),
      filletFacePath('fillet2', 'e_abc123'),
      importedFacePath('import1', 17),
      importedInstanceFacePath('import1', 17, 1),
    ]
    for (const p of paths) expect(p).not.toMatch(FLOAT_RE)
  })

  it('keys a cap by its own region entities, never by a group ordinal', () => {
    const region = capRegionKey(['@sk1/top', '@sk1/bottom'])
    expect(capFacePath('ex1', 'end', region)).toBe('ex1|cap|end|r|@sk1/bottom+@sk1/top')
    // A feature's only cap on a side needs no region to be told apart.
    expect(capFacePath('ex1', 'end', null)).toBe('ex1|cap|end')
    // Two regions keep two names; the same region keeps one across a set order.
    expect(capRegionKey(['@sk1/b', '@sk1/a'])).toBe(capRegionKey(['@sk1/a', '@sk1/b']))
    expect(capFacePath('ex1', 'end', capRegionKey(['@sk1/a'])))
      .not.toBe(capFacePath('ex1', 'end', capRegionKey(['@sk1/b'])))
    // A first region's cap must not depend on how many regions precede it:
    // the old ordinal suffix is not part of the path.
    expect(capFacePath('ex1', 'end', region)).not.toContain('|g0')
  })

  it('round-trips the expected path shapes', () => {
    expect(sideFacePath('extrude1', 'line3')).toBe('extrude1|side|line3')
    expect(capFacePath('extrude1', 'end', 'k')).toBe('extrude1|cap|end|r|k')
    expect(filletFacePath('fillet2', 'e_abc')).toBe('fillet2|fillet|e_abc')
    expect(importedFacePath('import1', 17)).toBe('import1|step|17')
    expect(importedInstanceFacePath('import1', 17, 0)).toBe('import1|step|17')
    expect(importedInstanceFacePath('import1', 17, 1)).toBe('import1|step|17|1')
  })

  it('names a split cap by its feature, body slot and side, and by nothing numeric', () => {
    expect(splitPlaneFacePath('sp1', 'body_ex1', 'above')).toBe('sp1|splitcap|body_ex1|above')
    expect(splitPlaneFacePath('sp1', 'body_ex1', 'below')).toBe('sp1|splitcap|body_ex1|below')
    expect(mintFaceUuid(splitPlaneFacePath('sp1', 'body_ex1', 'above')))
      .not.toBe(mintFaceUuid(splitPlaneFacePath('sp1', 'body_ex1', 'below')))
    // Two bodies in one split each get their own cap: the body slot keeps the
    // one UUID off two live faces.
    expect(mintFaceUuid(splitPlaneFacePath('sp1', 'body_ex1', 'above')))
      .not.toBe(mintFaceUuid(splitPlaneFacePath('sp1', 'body_ex2', 'above')))
    expect(splitPlaneFacePath('sp1', 'body_ex1', 'above')).not.toMatch(FLOAT_RE)
  })
})

describe('imported face paths', () => {
  it('separates two imports of the same file', () => {
    expect(mintFaceUuid(importedFacePath('import1', 17)))
      .not.toBe(mintFaceUuid(importedFacePath('import2', 17)))
  })

  it('separates two entities of one import, and never collides with a side face', () => {
    const a = mintFaceUuid(importedFacePath('import1', 17))
    const b = mintFaceUuid(importedFacePath('import1', 171))
    // `1|7` vs `17` would collide if the separator were dropped from the path.
    const c = mintFaceUuid(sideFacePath('import1', 'step'))
    expect(new Set([a, b, c]).size).toBe(3)
  })

  it('index 0 stays byte-identical to the plain imported face path', () => {
    // A single-solid import must not renumber: two docs that imported the same
    // part as the first solid of a multi-solid file both keep today's UUIDs.
    expect(mintFaceUuid(importedInstanceFacePath('import1', 17, 0)))
      .toBe(mintFaceUuid(importedFacePath('import1', 17)))
  })

  it('separates repeated placements of one part by solid index', () => {
    // Two placements of ONE part share their STEP entity ids; the per-solid
    // index is the only thing that keeps their UUIDs disjoint.
    const perIndex = [0, 1, 2].map(i => mintFaceUuid(importedInstanceFacePath('import1', 17, i)))
    expect(new Set(perIndex).size).toBe(3)
    // The entity-id separator is not enough on its own: entity 17 + index 1
    // must not collide with entity 171 at index 0.
    const neighbour = mintFaceUuid(importedInstanceFacePath('import1', 171, 0))
    expect(new Set([...perIndex, neighbour]).size).toBe(4)
  })
})

describe('face UUID minting', () => {
  it('is deterministic across two independent mints', () => {
    const a = mintFaceUuid(sideFacePath('extrude1', 'line3'))
    const b = mintFaceUuid(sideFacePath('extrude1', 'line3'))
    expect(a).toBe(b)
    expect(a.startsWith(FACE_UUID_PREFIX)).toBe(true)
  })

  it('distinguishes different construction slots', () => {
    const side = mintFaceUuid(sideFacePath('extrude1', 'line3'))
    const other = mintFaceUuid(sideFacePath('extrude1', 'line4'))
    const cap = mintFaceUuid(capFacePath('extrude1', 'start', 'k'))
    expect(new Set([side, other, cap]).size).toBe(3)
  })
})

describe('edge/vertex derivation', () => {
  it('derives an edge UUID from the unordered face pair', () => {
    const fa = mintFaceUuid(sideFacePath('e1', 'l1'))
    const fb = mintFaceUuid(capFacePath('e1', 'start', 'k'))
    expect(deriveEdgeUuid(fa, fb)).toBe(deriveEdgeUuid(fb, fa))
    expect(deriveEdgeUuid(fa, fb).startsWith(EDGE_UUID_PREFIX)).toBe(true)
  })

  it('derives a vertex UUID from the unordered face set', () => {
    const f = [mintFaceUuid('a'), mintFaceUuid('b'), mintFaceUuid('c')]
    const v1 = deriveVertexUuid(f)
    const v2 = deriveVertexUuid([f[2], f[0], f[1]])
    expect(v1).toBe(v2)
    expect(v1.startsWith(VERTEX_UUID_PREFIX)).toBe(true)
  })

  it('derives a corner-face UUID from the unordered neighbour set', () => {
    const f = [mintFaceUuid('a'), mintFaceUuid('b'), mintFaceUuid('c')]
    const c1 = deriveCornerFaceUuid(f)
    const c2 = deriveCornerFaceUuid([f[2], f[0], f[1]])
    expect(c1).toBe(c2)
    expect(c1.startsWith(FACE_UUID_PREFIX)).toBe(true)
    // Same ingredients as a vertex, different namespace: the |corner marker
    // keeps a corner patch from colliding with the vertex its blends meet at.
    expect(c1.slice(FACE_UUID_PREFIX.length)).not.toBe(deriveVertexUuid(f).slice(VERTEX_UUID_PREFIX.length))
    // One of several, and a face that finds the name taken, are other faces.
    expect(new Set([c1, deriveCornerFaceUuid(f, '|0/2'), deriveCornerFaceUuid(f, null, 1)]).size).toBe(3)
  })

  it('never gives one of several edges the name of a lone one', () => {
    const [fa, fb] = [mintFaceUuid('a'), mintFaceUuid('b')]
    // Also when nothing named meets the edge's ends.
    const names = [null, '', 'u_c', 'u_c|0/2'].map((key) => deriveEdgeUuid(fa, fb, key))
    expect(new Set(names).size).toBe(4)
  })
})

describe('mintPieceUuid', () => {
  const parent = mintFaceUuid('p')

  it('is found from the face it was cut from, over several cuts', () => {
    const piece = mintPieceUuid(parent, 'u_a,u_b')
    const again = mintPieceUuid(piece, 'u_a,u_c')
    for (const uuid of [piece, again]) {
      expect(isPieceOf(uuid, parent)).toBe(true)
      expect(uuid.startsWith(FACE_UUID_PREFIX)).toBe(true)
    }
    expect(isPieceOf(again, piece)).toBe(true)
    expect(isPieceOf(piece, again)).toBe(false)
    expect(isPieceOf(parent, parent)).toBe(false)
    expect(isPieceOf(piece, mintFaceUuid('q'))).toBe(false)
  })

  it('differs from its siblings in the leading digits, which ids are spelled from', () => {
    const [a, b] = ['u_a', 'u_b'].map((key) => mintPieceUuid(parent, key))
    expect(a.slice(0, 10)).not.toBe(b.slice(0, 10))
  })
})

describe('mintCopyUuid', () => {
  const copy = (uuid: string): string => mintCopyUuid(uuid, (source) => `${source}|copy`)

  it('keeps the copy of a piece a piece of the copied face, at any depth', () => {
    const parent = mintFaceUuid('ex1|side|l1')
    const piece = mintPieceUuid(parent, 'a')
    const inner = mintPieceUuid(piece, 'b')
    expect(copy(parent)).toBe(mintFaceUuid(`${parent}|copy`))
    expect(isPieceOf(copy(piece), copy(parent))).toBe(true)
    expect(isPieceOf(copy(inner), copy(piece))).toBe(true)
    expect(isPieceOf(copy(piece), parent)).toBe(false)
  })
})

describe('siblingKeys', () => {
  type Piece = { name: string; at: number }
  const keys = (...pieces: Piece[]): (string | null)[] => siblingKeys(pieces, (p) => p.name, (p) => [p.at])

  it('uses the name alone where it is unique, whatever the place', () => {
    expect(keys({ name: 'l', at: 5 }, { name: 'r', at: 1 })).toEqual(['l', 'r'])
    // Too close to rank, but nobody asks.
    expect(keys({ name: 'l', at: 1 }, { name: 'r', at: 1 })).toEqual(['l', 'r'])
  })

  it('a further sibling changes no name that is still unique', () => {
    expect(keys({ name: 'l', at: 5 }, { name: 'r', at: 1 }, { name: 'm', at: 0 }).slice(0, 2)).toEqual(['l', 'r'])
  })

  it('ranks the same name by place, and says out of how many', () => {
    expect(keys({ name: 'x', at: 5 }, { name: 'x', at: 1 }, { name: 'l', at: 3 })).toEqual(['x|2|x1/2', 'x|2|x0/2', 'l'])
    const three = keys({ name: 'x', at: 5 }, { name: 'x', at: 1 }, { name: 'x', at: 9 })
    expect(three).toEqual(['x|3|x1/3', 'x|3|x0/3', 'x|3|x2/3'])
  })

  describe('by place', () => {
    const places = (...at: number[][]): (string | null)[] =>
      siblingKeys(at, () => '', (p) => p).map((key) => key && key.split('|')[2])

    it('goes by the axis they are furthest apart on, not by a small difference on another', () => {
      const halves = places([0, 0.5], [0, -0.5])
      expect(halves).toEqual(['y1/2', 'y0/2'])
      // A hole drilled into one of them moves its centre sideways a little.
      expect(places([0.006, 0.5], [0, -0.5])).toEqual(halves)
      expect(places([-0.006, 0.5], [0, -0.5])).toEqual(halves)
    })

    it('with fixedAxes, growth across the near-tie threshold keeps the keys', () => {
      const fixed = (...at: number[][]): (string | null)[] =>
        siblingKeys(at, () => '', (p) => p, true).map((key) => key && key.split('|')[2])
      const near = fixed([0, 0], [0, 0.55], [0.5, 0], [0.5, 0.55])
      const grown = fixed([0, 0], [0, 0.56], [0.5, 0], [0.5, 0.56])
      // Growing y from 0.55 to 0.56 crosses the default rule's 0.9 near-tie
      // threshold, where it switches the primary axis from x to y.
      expect(grown).toEqual(near)
      expect(grown).toEqual(['x0/2.y0/2', 'x0/2.y1/2', 'x1/2.y0/2', 'x1/2.y1/2'])
      // The default rule keeps its old widest-axis names for the same points.
      expect(places([0, 0], [0, 0.56], [0.5, 0], [0.5, 0.56]))
        .toEqual(['y0/2.x0/2', 'y1/2.x0/2', 'y0/2.x1/2', 'y1/2.x1/2'])
      // A weak x spread (a tenth of y) is skipped as noise, so y orders the
      // corners first and x only tells each y pair apart.
      expect(fixed([0, 0], [0.1, 0], [0, 1], [0.1, 1]))
        .toEqual(['y0/2.x0/2', 'y0/2.x1/2', 'y1/2.x0/2', 'y1/2.x1/2'])
    })

    it('says which axis it went by, so another axis never answers', () => {
      const before = places([0, 0], [0.5, 0.3])
      const after = places([0, 0.5], [0.3, 0])
      expect(before.filter((key) => after.includes(key))).toEqual([])
    })

    it('takes a second axis where the first leaves some together', () => {
      expect(places([0, 0], [0, 0.5], [0.5, 0], [0.5, 0.5])).toEqual(['x0/2.y0/2', 'x0/2.y1/2', 'x1/2.y0/2', 'x1/2.y1/2'])
      expect(places([0, 0], [0, 0.5], [0.5 - 1e-12, 0], [0.5, 0.5])).toEqual(['x0/2.y0/2', 'x0/2.y1/2', 'x1/2.y0/2', 'x1/2.y1/2'])
      // A narrow x difference is noise until y leaves pairs together, then it
      // still tells each pair apart (the fixed x-first order steps aside first).
      expect(places([0, 0], [0.1, 0], [0, 1], [0.1, 1]))
        .toEqual(['y0/2.x0/2', 'y0/2.x1/2', 'y1/2.x0/2', 'y1/2.x1/2'])
    })

    it('names only those that lie clearly apart', () => {
      expect(places([0, 0], [0.004, 0.003], [0.5, 0])).toEqual([null, null, 'x1/2'])
      expect(places([NaN, 0], [0.5, 0])).toEqual([null, null])
    })
  })

  it('gives no key to the ones neither name nor place tells apart', () => {
    expect(keys({ name: 'x', at: 1 }, { name: 'x', at: 1 }, { name: 'l', at: 1 })).toEqual([null, null, 'l'])
  })
})

describe('orderSplitChildren', () => {
  it('sorts stably by the normalized key', () => {
    const children: SplitChild<string>[] = [
      { item: 'right', key: [0.8, 0.5] },
      { item: 'left', key: [0.2, 0.5] },
    ]
    expect(orderSplitChildren(children)).toEqual(['left', 'right'])
  })

  it('keys must already be normalized: a raw-scale shrink turns a clear order into a near-tie', () => {
    // The old "resize invariance" test fed byte-identical keys before/after and
    // asserted nothing. The real contract is that CALLERS normalize (normalizedWorldKey
    // divides by the parent's characteristic length), so a uniform
    // parent resize leaves the key unchanged. This test pins the boundary: raw world
    // keys are NOT resize-invariant, and `orderSplitChildren` correctly turns the
    // shrunk, ambiguous pair into a refusal. Both siblings 5 units apart in a 10-unit
    // part are clearly ordered; after a 1000x shrink they sit within SPLIT_EPS and
    // the ordering refuses.
    const fullSize: SplitChild<string>[] = [
      { item: 'a', key: [5.0] },
      { item: 'b', key: [5.5] },
    ]
    const shrunk: SplitChild<string>[] = [
      { item: 'a', key: [0.005] },
      { item: 'b', key: [0.0055] },
    ]
    expect(orderSplitChildren(fullSize)).toEqual(['a', 'b'])
    expect(orderSplitChildren(shrunk)).toBeNull()
  })

  it('refuses (returns null) on a NaN key component, not insertion order', () => {
    // NaN compares as equal in keyLess, so without an explicit check a geometry-read
    // failure falls through to the stable sort's insertion order -- OCC-explorer
    // order by another name. The second component here is far apart, so the old
    // keyDistance accidentally ignores the NaN and 'broken' silently sorts last.
    const children: SplitChild<string>[] = [
      { item: 'broken', key: [NaN, 100] },
      { item: 'left', key: [0.1, 0] },
      { item: 'right', key: [0.9, 0] },
    ]
    expect(orderSplitChildren(children)).toBeNull()
  })

  it('refuses on NaN even when every other sibling would order clearly', () => {
    const children: SplitChild<string>[] = [
      { item: 'far-left', key: [0.1] },
      { item: 'broken', key: [NaN] },
      { item: 'far-right', key: [0.9] },
    ]
    expect(orderSplitChildren(children)).toBeNull()
  })

  it('refuses (returns null) on a near-tie within SPLIT_EPS', () => {
    const children: SplitChild<string>[] = [
      { item: 'a', key: [0.5] },
      { item: 'b', key: [0.5 + SPLIT_EPS / 2] },
    ]
    expect(orderSplitChildren(children)).toBeNull()
  })

  it('refuses on a near-tie that is split by an interleaving sibling', () => {
    // The escape an adjacent-only check misses: 'left' and 'right' differ in the
    // first component by less than SPLIT_EPS, but 'middle' interleaves
    // lexicographically between them (its first component sits between theirs)
    // while being far away in its second component. Sorted order is
    // [left, middle, right], so every ADJACENT pair is far apart and the old
    // loop let the near-tied outer pair slip through ordered.
    const children: SplitChild<string>[] = [
      { item: 'middle', key: [0.5 + SPLIT_EPS / 4, 100] },
      { item: 'left', key: [0.5, 0] },
      { item: 'right', key: [0.5 + SPLIT_EPS / 2, 0] },
    ]
    expect(orderSplitChildren(children)).toBeNull()
  })

  it('orders by topological side index when supplied', () => {
    const children: SplitChild<string>[] = [
      { item: 'tool-side', key: [1] },
      { item: 'keep-side', key: [0] },
    ]
    expect(orderSplitChildren(children)).toEqual(['keep-side', 'tool-side'])
  })
})

describe('array instance naming', () => {
  it('keeps a non-negative 1D index byte-identical to the old position path', () => {
    // The fixture is the exact string the position-based naming minted; a
    // document authored before the instance model must keep every copy UUID.
    expect(arrayInstancePath('u_parent', 'pt1', '3')).toBe('u_parent|array|pt1|3')
    expect(arrayInstancePath('u_parent', 'pt1', 3)).toBe('u_parent|array|pt1|3')
  })

  it('gives a reverse-side instance and a grid cell their own paths', () => {
    const seed = arrayInstancePath('u_parent', 'pt1', '1')
    expect(arrayInstancePath('u_parent', 'pt1', '-1')).not.toBe(seed)
    expect(arrayInstancePath('u_parent', 'pt1', '2:-1')).not.toBe(seed)
    expect(arrayInstancePath('u_parent', 'pt1', '2:-1')).not.toBe(arrayInstancePath('u_parent', 'pt1', '1:2'))
  })
})
