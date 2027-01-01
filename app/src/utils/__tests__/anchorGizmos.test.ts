// Stage 7.5's hover gate, tested without a viewport: entity hits in, positioned
// triads out. The rule under test is that nothing is drawn unless the cursor
// resolves an entity, and that the reveal table expands the first hit's entity
// only while the other hits contribute their own refs.

import { describe, it, expect } from 'vitest'
import {
  buildAnchorTable,
  deriveAnchorFrame,
  lookupAnchor,
  mergeAnchorGizmos,
  nextOrbHit,
  orbAtCursor,
  orbsAtCursor,
  refFrame,
  resolveAnchorGizmos,
  type AnchorGizmo,
  type AnchorTable,
} from '@/utils/anchorGizmos'
import {
  assemblyBuiltinEntityKey,
  assemblyEntityKey,
  type EntityMateRefs,
} from '@/utils/anchorCandidates'
import { ASSEMBLY_HANDLE, ASSEMBLY_TOP_ID } from '@/utils/assemblyBuiltins'
import type { MateAnchorDescriptor } from '@/types/cad'
import type { Vec3 } from '@/utils/transform3d'

const PART = 'h1'
const VERT = assemblyEntityKey(PART, 0, 'vertex', 0)
const EDGE = assemblyEntityKey(PART, 0, 'edge', 0)
const FACE = assemblyEntityKey(PART, 0, 'face', 0)
const FREEFORM = assemblyEntityKey(PART, 0, 'face', 1)

const ENTITY_MATE_REFS: EntityMateRefs = {
  [VERT]: [{ part: PART, anchor: 'a_v' }],
  [EDGE]: [{ part: PART, anchor: 'a_e' }],
  [FACE]: [{ part: PART, anchor: 'a_f' }],
  [FREEFORM]: [],
}

const TABLE: AnchorTable = buildAnchorTable({
  [PART]: {
    a_v: { kind: 'point', point: [1, 1, 1], axis: [0, 0, 1] },
    a_e: { kind: 'line', point: [1, 1, 0], axis: [1, 0, 0] },
    a_f: { kind: 'plane', point: [1, 0, 0], axis: [0, 1, 0] },
  },
})

/** Resolver order at a corner: vertex wins, then the edge, then the face. */
const CORNER_HITS = [{ entityKey: VERT }, { entityKey: EDGE }, { entityKey: FACE }]

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

describe('deriveAnchorFrame', () => {
  it('keeps the anchor axis as the primary arm', () => {
    const [primary] = deriveAnchorFrame([0, 0, 5])
    expect(primary).toEqual([0, 0, 1])
  })

  it('derives an orthonormal frame', () => {
    const [u, v, w] = deriveAnchorFrame([1, 1, 1])
    for (const arm of [u, v, w]) expect(Math.hypot(...arm)).toBeCloseTo(1, 9)
    expect(dot(u, v)).toBeCloseTo(0, 9)
    expect(dot(v, w)).toBeCloseTo(0, 9)
    expect(dot(u, w)).toBeCloseTo(0, 9)
  })

  it('is deterministic: the same axis always yields the same triad', () => {
    expect(deriveAnchorFrame([0, 1, 0])).toEqual(deriveAnchorFrame([0, 2, 0]))
  })

  it('falls back to the world frame on a degenerate axis rather than emitting NaN', () => {
    expect(deriveAnchorFrame([0, 0, 0])).toEqual([[1, 0, 0], [0, 1, 0], [0, 0, 1]])
  })

  it('turns the secondary arms with a supplied part basis instead of the world', () => {
    // A part rolled 90 deg about its own Z (the anchor axis): the in-plane arms
    // must follow the part's X/Y, not stay world-aligned.
    const rolled: Vec3[] = [[0, 1, 0], [-1, 0, 0], [0, 0, 1]]
    const [primary, u, v] = deriveAnchorFrame([0, 0, 1], rolled)
    expect(primary).toEqual([0, 0, 1])
    // The secondary arms lie along the part's rolled X/Y, up to sign.
    for (const arm of [u, v]) expect(Math.abs(arm[2])).toBeCloseTo(0, 9)
    expect(Math.max(Math.abs(dot(u, rolled[0])), Math.abs(dot(u, rolled[1])))).toBeCloseTo(1, 9)
  })
})

describe('buildAnchorTable', () => {
  it('folds the assembly built-ins in under the reserved handle', () => {
    const anchor = lookupAnchor(TABLE, { part: ASSEMBLY_HANDLE, anchor: ASSEMBLY_TOP_ID })
    // x_axis = canonicalPerp of the Top plane's +Y normal (y crossed with x).
    expect(anchor).toEqual({ kind: 'plane', point: [0, 0, 0], axis: [0, 1, 0], x_axis: [0, 0, -1] })
  })

  it('keeps the parts it was given', () => {
    expect(lookupAnchor(TABLE, { part: PART, anchor: 'a_f' })?.point).toEqual([1, 0, 0])
  })
})

function orbAt(key: string, point: Vec3): AnchorGizmo {
  return {
    key,
    ref: { part: PART, anchor: key.split('|')[1] },
    point,
    axes: [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
    aimed: false,
  }
}

function identityToScreen(point: Vec3): [number, number] {
  return [point[0], point[1]]
}

describe('orbAtCursor', () => {
  it('returns the nearest orb inside the radius', () => {
    const near = orbAt('p|a_near', [10, 10, 0])
    const nearish = orbAt('p|a_nearish', [14, 10, 0])
    const gizmos = [nearish, near]
    expect(orbAtCursor(gizmos, identityToScreen, { x: 10, y: 10 }, 14)).toBe(near)
    expect(orbAtCursor(gizmos, identityToScreen, { x: 14, y: 10 }, 14)).toBe(nearish)
  })

  it('returns null when no orb centre lies within the radius', () => {
    const gizmos = [orbAt('p|a', [10, 10, 0])]
    expect(orbAtCursor(gizmos, identityToScreen, { x: 40, y: 10 }, 14)).toBeNull()
  })

  it('returns null when a point does not project', () => {
    const gizmos = [orbAt('p|a', [10, 10, 0])]
    expect(orbAtCursor(gizmos, () => null, { x: 10, y: 10 }, 14)).toBeNull()
  })

  it('prefers the earlier orb on an equal distance, which is the candidate order', () => {
    const first = orbAt('p|first', [10, 10, 0])
    const second = orbAt('p|second', [10, 10, 0])
    expect(orbAtCursor([first, second], identityToScreen, { x: 10, y: 10 }, 14)).toBe(first)
  })

  it('lists every hit nearest first and keeps the earlier orb on a tie', () => {
    const first = orbAt('p|first', [10, 10, 0])
    const second = orbAt('p|second', [10, 10, 0])
    const near = orbAt('p|near', [10, 11, 0])
    const hits = orbsAtCursor([first, second, near], identityToScreen, { x: 10, y: 10 }, 14)
    expect(hits.map(hit => hit.key)).toEqual(['p|first', 'p|second', 'p|near'])
  })
})

describe('nextOrbHit', () => {
  it('starts at the nearest orb, then advances through the same cluster', () => {
    const first = { key: 'first' }
    const second = { key: 'second' }
    const hits = [first, second]
    const one = nextOrbHit(hits, null)!
    expect(one.hit).toBe(first)
    const two = nextOrbHit(hits, one.cycle)!
    expect(two.hit).toBe(second)
    const three = nextOrbHit(hits, two.cycle)!
    expect(three.hit).toBe(first)
  })

  it('starts a different cluster at its nearest orb and leaves a single orb fixed', () => {
    const single = { key: 'single' }
    const first = nextOrbHit([single], null)!
    const again = nextOrbHit([single], first.cycle)!
    expect(again.hit).toBe(single)

    const other = { key: 'other' }
    const moved = nextOrbHit([other], first.cycle)!
    expect(moved.hit).toBe(other)
    expect(nextOrbHit([], first.cycle)).toBeNull()
  })
})

describe('resolveAnchorGizmos', () => {
  it('draws nothing by default: no hover, no anchors', () => {
    expect(resolveAnchorGizmos([], ENTITY_MATE_REFS, TABLE)).toEqual([])
  })

  it('hovering a face resolves exactly that face anchor', () => {
    const gizmos = resolveAnchorGizmos([{ entityKey: FACE }], ENTITY_MATE_REFS, TABLE)
    expect(gizmos).toHaveLength(1)
    expect(gizmos[0].ref).toEqual({ part: PART, anchor: 'a_f' })
    expect(gizmos[0].point).toEqual([1, 0, 0])
    expect(gizmos[0].axes[0]).toEqual([0, 1, 0])
  })

  it('a corner hover resolves the shared-point set the pick cycles, in the same order', () => {
    const gizmos = resolveAnchorGizmos(CORNER_HITS, ENTITY_MATE_REFS, TABLE)
    expect(gizmos.map(g => g.ref.anchor)).toEqual(['a_v', 'a_e', 'a_f'])
  })

  it('an anchor-less entity offers no gizmo', () => {
    expect(resolveAnchorGizmos([{ entityKey: FREEFORM }], ENTITY_MATE_REFS, TABLE)).toEqual([])
  })

  it('marks the aimed candidate and only it', () => {
    const gizmos = resolveAnchorGizmos(
      CORNER_HITS, ENTITY_MATE_REFS, TABLE, { part: PART, anchor: 'a_e' },
    )
    expect(gizmos.map(g => g.aimed)).toEqual([false, true, false])
  })

  it('tags every candidate with the armed reference slot', () => {
    const gizmos = resolveAnchorGizmos(
      CORNER_HITS, ENTITY_MATE_REFS, TABLE, { part: PART, anchor: 'a_e' },
      undefined, undefined, 'b',
    )
    expect(gizmos.map(g => g.slot)).toEqual(['b', 'b', 'b'])
  })

  it('drops a candidate whose anchor the table does not carry, rather than drawing it at the origin', () => {
    const refs: EntityMateRefs = { [FACE]: [{ part: PART, anchor: 'ghost' }] }
    expect(resolveAnchorGizmos([{ entityKey: FACE }], refs, TABLE)).toEqual([])
  })

  it('resolves a built-in plane hover through the reserved handle', () => {
    const key = assemblyBuiltinEntityKey(ASSEMBLY_TOP_ID)
    const refs: EntityMateRefs = { [key]: [{ part: ASSEMBLY_HANDLE, anchor: ASSEMBLY_TOP_ID }] }
    const gizmos = resolveAnchorGizmos([{ entityKey: key }], refs, TABLE)
    expect(gizmos).toHaveLength(1)
    expect(gizmos[0].axes[0]).toEqual([0, 1, 0])
  })

  it('expands the reveal for the first hit only and keeps other hits on their own refs', () => {
    const edge = assemblyEntityKey(PART, 0, 'edge', 0)
    const refs: EntityMateRefs = {
      [FACE]: [{ part: PART, anchor: 'a_f' }],
      [edge]: [{ part: PART, anchor: 'a_e' }],
    }
    const reveal: EntityMateRefs = {
      [FACE]: [{ part: PART, anchor: 'a_f' }, { part: PART, anchor: 'a_b' }],
      [edge]: [{ part: PART, anchor: 'a_e' }, { part: PART, anchor: 'a_unrevealed' }],
    }
    const table = buildAnchorTable({
      [PART]: {
        a_f: { kind: 'plane', point: [1, 0, 0], axis: [0, 1, 0] },
        a_b: { kind: 'line', point: [2, 0, 0], axis: [1, 0, 0] },
        a_e: { kind: 'line', point: [3, 1, 0], axis: [1, 0, 0] },
        a_unrevealed: { kind: 'point', point: [4, 1, 0], axis: [0, 0, 1] },
      },
    })
    const gizmos = resolveAnchorGizmos(
      [{ entityKey: FACE }, { entityKey: edge }], refs, table,
      null, undefined, undefined, undefined, reveal,
    )
    // The face's boundary edge borrows the face normal; the edge hit behind
    // keeps its own direction.
    expect(gizmos.map(g => g.key)).toEqual([`${PART}|a_f`, `${PART}|a_b|a_f`, `${PART}|a_e`])
  })

  it('a corner pixel with 3 face hits draws one face boundary plus the other hits own orbs', () => {
    const FACE_B = assemblyEntityKey(PART, 0, 'face', 2)
    const FACE_C = assemblyEntityKey(PART, 0, 'face', 3)
    const refs: EntityMateRefs = {
      [FACE]: [{ part: PART, anchor: 'a_f' }],
      [FACE_B]: [{ part: PART, anchor: 'a_fb' }],
      [FACE_C]: [{ part: PART, anchor: 'a_fc' }],
    }
    const reveal: EntityMateRefs = {
      [FACE]: [
        { part: PART, anchor: 'a_f' },
        { part: PART, anchor: 'a_edge' },
        { part: PART, anchor: 'a_corner' },
      ],
      [FACE_B]: [{ part: PART, anchor: 'a_fb' }, { part: PART, anchor: 'a_b_extra' }],
      [FACE_C]: [{ part: PART, anchor: 'a_fc' }, { part: PART, anchor: 'a_c_extra' }],
    }
    const table = buildAnchorTable({
      [PART]: {
        a_f: { kind: 'plane', point: [1, 0, 0], axis: [0, 1, 0] },
        a_edge: { kind: 'line', point: [2, 0, 0], axis: [1, 0, 0] },
        a_corner: { kind: 'point', point: [3, 0, 0], axis: [0, 0, 1] },
        a_fb: { kind: 'plane', point: [4, 0, 0], axis: [0, 1, 0] },
        a_fc: { kind: 'plane', point: [5, 0, 0], axis: [0, 1, 0] },
        a_b_extra: { kind: 'line', point: [6, 0, 0], axis: [1, 0, 0] },
        a_c_extra: { kind: 'point', point: [7, 0, 0], axis: [0, 0, 1] },
      },
    })
    const gizmos = resolveAnchorGizmos(
      [{ entityKey: FACE }, { entityKey: FACE_B }, { entityKey: FACE_C }],
      refs, table, null, undefined, undefined, undefined, reveal,
    )
    expect(gizmos.map(g => g.key)).toEqual([
      `${PART}|a_f`, `${PART}|a_edge|a_f`, `${PART}|a_corner|a_f`, `${PART}|a_fb`, `${PART}|a_fc`,
    ])
    expect(new Set(gizmos.map(g => g.key)).size).toBe(gizmos.length)
  })

  it('every ball of a hovered plane face is oriented by the face normal', () => {
    const reveal: EntityMateRefs = {
      [FACE]: [
        { part: PART, anchor: 'a_f' },
        { part: PART, anchor: 'a_edge' },
        { part: PART, anchor: 'a_corner' },
      ],
    }
    const table = buildAnchorTable({
      [PART]: {
        a_f: { kind: 'plane', point: [1, 0, 0], axis: [0, 1, 0], x_axis: [1, 0, 0] },
        a_edge: { kind: 'line', point: [2, 0, 0], axis: [1, 0, 0] },
        a_corner: { kind: 'point', point: [3, 0, 0], axis: [0, 0, 1] },
      },
    })
    const gizmos = resolveAnchorGizmos(
      [{ entityKey: FACE }], { [FACE]: [{ part: PART, anchor: 'a_f' }] }, table,
      null, undefined, undefined, undefined, reveal,
    )
    expect(gizmos.map(g => g.axes[0])).toEqual([[0, 1, 0], [0, 1, 0], [0, 1, 0]])
    // Each ball still sits at its own point.
    expect(gizmos.map(g => g.point[0])).toEqual([1, 2, 3])
  })

  it('aims the candidate whose borrowed axis matches the aimed ref, not its bare twin', () => {
    const reveal: EntityMateRefs = {
      [FACE]: [{ part: PART, anchor: 'a_f' }, { part: PART, anchor: 'a_corner' }],
    }
    const table = buildAnchorTable({
      [PART]: {
        a_f: { kind: 'plane', point: [1, 0, 0], axis: [0, 1, 0] },
        a_corner: { kind: 'point', point: [3, 0, 0], axis: [0, 0, 1] },
      },
    })
    const hits = [{ entityKey: FACE }]
    const own = { [FACE]: [{ part: PART, anchor: 'a_f' }] }
    const bare = resolveAnchorGizmos(hits, own, table, { part: PART, anchor: 'a_corner' },
      undefined, undefined, undefined, reveal)
    expect(bare.some(g => g.aimed)).toBe(false)
    const stamped = resolveAnchorGizmos(hits, own, table, { part: PART, anchor: 'a_corner', axis_anchor: 'a_f' },
      undefined, undefined, undefined, reveal)
    expect(stamped.filter(g => g.aimed).map(g => g.key)).toEqual([`${PART}|a_corner|a_f`])
  })

  it('a 9-ref box face reveal draws 9 orbs with unique keys', () => {
    const anchors: string[] = []
    const tableAnchors: AnchorTable = buildAnchorTable({ [PART]: {} })
    for (let i = 0; i < 9; i++) {
      const anchor = `a${i}`
      anchors.push(anchor)
      tableAnchors[PART][anchor] = {
        kind: i === 0 ? 'plane' : i < 5 ? 'line' : 'point',
        point: [i, 0, 0],
        axis: i === 0 ? [0, 1, 0] : [1, 0, 0],
      }
    }
    const refs: EntityMateRefs = { [FACE]: [{ part: PART, anchor: 'a0' }] }
    const reveal: EntityMateRefs = {
      [FACE]: anchors.map(anchor => ({ part: PART, anchor })),
    }
    const gizmos = resolveAnchorGizmos(
      [{ entityKey: FACE }], refs, tableAnchors,
      null, undefined, undefined, undefined, reveal,
    )
    expect(gizmos).toHaveLength(9)
    expect(new Set(gizmos.map(g => g.key)).size).toBe(9)
  })

  it('keys gizmos per reference so two instances of one part do not collide', () => {
    const other = assemblyEntityKey('h2', 0, 'face', 0)
    const table = buildAnchorTable({
      [PART]: { a_f: { kind: 'plane', point: [1, 0, 0], axis: [0, 1, 0] } },
      h2: { a_f: { kind: 'plane', point: [9, 0, 0], axis: [0, 1, 0] } },
    })
    const refs: EntityMateRefs = {
      [FACE]: [{ part: PART, anchor: 'a_f' }],
      [other]: [{ part: 'h2', anchor: 'a_f' }],
    }
    const gizmos = resolveAnchorGizmos([{ entityKey: FACE }, { entityKey: other }], refs, table)
    expect(gizmos.map(g => g.key)).toEqual([`${PART}|a_f`, 'h2|a_f'])
    expect(gizmos.map(g => g.point[0])).toEqual([1, 9])
  })
})

describe('mergeAnchorGizmos', () => {
  function orb(key: string, aimed: boolean, x = 0): AnchorGizmo {
    return {
      key,
      ref: { part: PART, anchor: key.split('|')[1] },
      point: [x, 0, 0],
      axes: [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
      aimed,
    }
  }

  it('returns the hover list unchanged when nothing is committed', () => {
    const hover = [orb('p|a', false)]
    expect(mergeAnchorGizmos([], hover)).toEqual(hover)
  })

  it('appends hover-only candidates after the committed orbs', () => {
    const merged = mergeAnchorGizmos([orb('p|a', true, 1)], [orb('p|b', false, 2)])
    expect(merged.map(g => g.key)).toEqual(['p|a', 'p|b'])
  })

  it('draws an orb under the cursor once, committed order and dot kept', () => {
    // The committed ref is also the candidate the cursor rests on; the live
    // candidate is not the aimed one, so only the committed selected dot may
    // survive. It must not add a second orb for the same reference.
    const merged = mergeAnchorGizmos([orb('p|a', true, 1)], [orb('p|a', false, 1), orb('p|c', true, 3)])
    expect(merged.map(g => g.key)).toEqual(['p|a', 'p|c'])
    expect(merged[0].aimed).toBe(true)
    expect(merged[1].aimed).toBe(true)
  })

  it('lets a hover candidate add the aimed mark and its slot to a committed orb', () => {
    const merged = mergeAnchorGizmos([orb('p|a', false)], [{ ...orb('p|a', true), slot: 'b' }])
    expect(merged).toHaveLength(1)
    expect(merged[0].aimed).toBe(true)
    expect(merged[0].slot).toBe('b')
  })
})

describe('descriptor-aware lookup (C5)', () => {
  const moved: MateAnchorDescriptor = {
    geom_hash: '@gdf|moved', kind: 'plane', created_by: 'f1', point: [5, 0, 0],
  }
  const descriptors = { [PART]: { a_f: moved } }

  it('re-finds a current anchor by descriptor when the ref id misses the table', () => {
    const ref = { part: PART, anchor: 'a_stale', anchor_descriptor: moved }
    expect(lookupAnchor(TABLE, ref, descriptors)?.point).toEqual([1, 0, 0])
  })

  it('stays dropped when the ref carries no descriptor', () => {
    expect(lookupAnchor(TABLE, { part: PART, anchor: 'a_stale' }, descriptors)).toBeUndefined()
  })

  it('resolveAnchorGizmos resolves a stale ref through the descriptors table', () => {
    const refs: EntityMateRefs = { [FACE]: [{ part: PART, anchor: 'a_stale', anchor_descriptor: moved }] }
    const gizmos = resolveAnchorGizmos([{ entityKey: FACE }], refs, TABLE, null, undefined, descriptors)
    expect(gizmos).toHaveLength(1)
    expect(gizmos[0].point).toEqual([1, 0, 0])
  })
})

describe('refFrame', () => {
  const table = buildAnchorTable({
    [PART]: {
      a_corner: { kind: 'point', point: [3, 0, 0], axis: [0, 0, 1], x_axis: [1, 0, 0] },
      a_f: { kind: 'plane', point: [1, 0, 0], axis: [0, 1, 0], x_axis: [0, 0, 1] },
    },
  })

  it('composes the point from the anchor and axis and x_axis from the axis source', () => {
    expect(refFrame(table, { part: PART, anchor: 'a_corner', axis_anchor: 'a_f' })).toEqual({
      kind: 'point', point: [3, 0, 0], axis: [0, 1, 0], x_axis: [0, 0, 1],
    })
  })

  it('is the anchor itself without an axis source', () => {
    expect(refFrame(table, { part: PART, anchor: 'a_corner' })).toEqual(table[PART].a_corner)
  })

  it('is undefined when either id is stale', () => {
    expect(refFrame(table, { part: PART, anchor: 'gone', axis_anchor: 'a_f' })).toBeUndefined()
    expect(refFrame(table, { part: PART, anchor: 'a_corner', axis_anchor: 'gone' })).toBeUndefined()
  })
})

describe('refFrame with an axis-less source', () => {
  it('keeps the own frame when the source is a point, as the solve does', () => {
    const table = buildAnchorTable({
      [PART]: {
        a_v: { kind: 'point', point: [1, 0, 0], axis: [0, 0, 1] },
        a_w: { kind: 'point', point: [2, 0, 0], axis: [1, 0, 0] },
      },
    })
    expect(refFrame(table, { part: PART, anchor: 'a_v', axis_anchor: 'a_w' })).toEqual(table[PART].a_v)
  })
})
