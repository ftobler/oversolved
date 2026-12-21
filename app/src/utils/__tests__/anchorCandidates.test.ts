// Stage 7's pick contract, exercised with synthetic hits: no ID buffer, no
// canvas, no store. A hit list in, a candidate set out.

import { describe, it, expect } from 'vitest'
import {
  assemblyBuiltinEntityKey,
  assemblyEntityKey,
  cycleIndex,
  refFromKey,
  refKey,
  resolveCandidates,
  resolveRevealCandidates,
  type AnchorKindTable,
  type EntityMateRefs,
} from '@/utils/anchorCandidates'
import { ASSEMBLY_HANDLE, ASSEMBLY_TOP_ID } from '@/utils/assemblyBuiltins'

const PART = 'inst_a1'

// A corner of `PART`: three faces, three edges, one vertex, each with one anchor.
const CORNER_FACE = [0, 1, 2].map(i => assemblyEntityKey(PART, 0, 'face', i))
const CORNER_EDGE = [0, 1, 2].map(i => assemblyEntityKey(PART, 0, 'edge', i))
const CORNER_VERT = assemblyEntityKey(PART, 0, 'vertex', 0)
/** An extrude over a spline profile: picked, but carrying no anchor. */
const FREEFORM_FACE = assemblyEntityKey(PART, 0, 'face', 9)

const REFS: EntityMateRefs = {
  [CORNER_VERT]: [{ part: PART, anchor: 'a_v0' }],
  [CORNER_EDGE[0]]: [{ part: PART, anchor: 'a_e0' }],
  [CORNER_EDGE[1]]: [{ part: PART, anchor: 'a_e1' }],
  [CORNER_EDGE[2]]: [{ part: PART, anchor: 'a_e2' }],
  [CORNER_FACE[0]]: [{ part: PART, anchor: 'a_f0' }],
  [CORNER_FACE[1]]: [{ part: PART, anchor: 'a_f1' }],
  [CORNER_FACE[2]]: [{ part: PART, anchor: 'a_f2' }],
  [FREEFORM_FACE]: [],
  [assemblyBuiltinEntityKey(ASSEMBLY_TOP_ID)]: [{ part: ASSEMBLY_HANDLE, anchor: ASSEMBLY_TOP_ID }],
}

/** Hits arrive resolver-ordered: vertex, then edges, then faces. */
const CORNER_HITS = [
  { entityKey: CORNER_VERT },
  ...CORNER_EDGE.map(entityKey => ({ entityKey })),
  ...CORNER_FACE.map(entityKey => ({ entityKey })),
]

describe('resolveCandidates', () => {
  it('a corner hit resolves to more than one candidate mate ref', () => {
    const cands = resolveCandidates(CORNER_HITS, REFS)
    expect(cands).toHaveLength(7)
    expect(cands[0]).toEqual({ part: PART, anchor: 'a_v0' })
  })

  it('preserves resolver order, so the first candidate is the singleton pick', () => {
    const cands = resolveCandidates(CORNER_HITS, REFS)
    expect(cands.map(c => c.anchor)).toEqual([
      'a_v0', 'a_e0', 'a_e1', 'a_e2', 'a_f0', 'a_f1', 'a_f2',
    ])
  })

  it('a non-corner hit resolves to exactly one candidate', () => {
    expect(resolveCandidates([{ entityKey: CORNER_FACE[0] }], REFS)).toEqual([
      { part: PART, anchor: 'a_f0' },
    ])
  })

  it('a hit on an anchor-less freeform entity resolves to an empty set', () => {
    expect(resolveCandidates([{ entityKey: FREEFORM_FACE }], REFS)).toEqual([])
  })

  it('an unknown entity key contributes nothing rather than throwing', () => {
    expect(resolveCandidates([{ entityKey: 'who|0|face|3' }], REFS)).toEqual([])
  })

  it('an entity offering several anchors yields several candidates', () => {
    const refs: EntityMateRefs = {
      [CORNER_VERT]: [
        { part: PART, anchor: 'a_v0' },
        { part: PART, anchor: 'a_v0_alt' },
      ],
    }
    expect(resolveCandidates([{ entityKey: CORNER_VERT }], refs)).toHaveLength(2)
  })

  it('dedupes a mate ref two hit entities both name', () => {
    const shared = { part: PART, anchor: 'a_shared' }
    const refs: EntityMateRefs = {
      [CORNER_EDGE[0]]: [shared],
      [CORNER_EDGE[1]]: [{ ...shared }],  // same (part, anchor), different object
    }
    const cands = resolveCandidates(
      [{ entityKey: CORNER_EDGE[0] }, { entityKey: CORNER_EDGE[1] }], refs,
    )
    expect(cands).toEqual([shared])
  })

  it('resolves an assembly built-in plane to the reserved assembly handle', () => {
    const cands = resolveCandidates([{ entityKey: assemblyBuiltinEntityKey(ASSEMBLY_TOP_ID) }], REFS)
    expect(cands).toEqual([{ part: ASSEMBLY_HANDLE, anchor: ASSEMBLY_TOP_ID }])
  })
})

describe('assemblyEntityKey', () => {
  it('separates two instances of the same part', () => {
    expect(assemblyEntityKey('h1', 0, 'face', 3)).not.toBe(assemblyEntityKey('h2', 0, 'face', 3))
  })

  it('separates kinds sharing an index', () => {
    expect(assemblyEntityKey('h1', 0, 'face', 3)).not.toBe(assemblyEntityKey('h1', 0, 'edge', 3))
  })

  it('separates bodies of one part', () => {
    expect(assemblyEntityKey('h1', 0, 'face', 3)).not.toBe(assemblyEntityKey('h1', 1, 'face', 3))
  })
})

describe('cycleIndex', () => {
  it('advances and wraps', () => {
    expect(cycleIndex(3, 0)).toBe(1)
    expect(cycleIndex(3, 1)).toBe(2)
    expect(cycleIndex(3, 2)).toBe(0)
  })

  it('stays at -1 on an empty set', () => {
    expect(cycleIndex(0, -1)).toBe(-1)
  })

  it('lands on the only candidate of a single-element set', () => {
    expect(cycleIndex(1, 0)).toBe(0)
  })
})

describe('axis context (stampAxisContext)', () => {
  const FACE = CORNER_FACE[0]
  const FACE_2 = CORNER_FACE[1]
  const EDGE = CORNER_EDGE[0]
  const ARC = assemblyEntityKey(PART, 0, 'edge', 7)
  const KINDS: AnchorKindTable = {
    [PART]: {
      a_f0: { kind: 'plane' }, a_f1: { kind: 'plane' },
      a_e0: { kind: 'line' }, a_v0: { kind: 'point' }, a_v1: { kind: 'point' },
      a_arc: { kind: 'circle' }, a_arc_mid: { kind: 'point' },
    },
  }
  const own: EntityMateRefs = {
    [FACE]: [{ part: PART, anchor: 'a_f0' }],
    [FACE_2]: [{ part: PART, anchor: 'a_f1' }],
    [EDGE]: [{ part: PART, anchor: 'a_e0' }],
    [CORNER_VERT]: [{ part: PART, anchor: 'a_v0' }],
    [ARC]: [{ part: PART, anchor: 'a_arc' }, { part: PART, anchor: 'a_arc_mid' }],
  }
  const reveal: EntityMateRefs = {
    ...own,
    [FACE]: [{ part: PART, anchor: 'a_f0' }, { part: PART, anchor: 'a_e0' }, { part: PART, anchor: 'a_v0' }],
    [EDGE]: [{ part: PART, anchor: 'a_e0' }, { part: PART, anchor: 'a_v0' }, { part: PART, anchor: 'a_v1' }],
  }

  it('a face hover stamps its edge midpoints and corners with the face and leaves its own ref bare', () => {
    expect(resolveRevealCandidates([{ entityKey: FACE }], own, reveal, KINDS)).toEqual([
      { part: PART, anchor: 'a_f0' },
      { part: PART, anchor: 'a_e0', axis_anchor: 'a_f0' },
      { part: PART, anchor: 'a_v0', axis_anchor: 'a_f0' },
    ])
  })

  it('an edge hover stamps its ends with the edge and keeps its own direction', () => {
    expect(resolveRevealCandidates([{ entityKey: EDGE }], own, reveal, KINDS)).toEqual([
      { part: PART, anchor: 'a_e0' },
      { part: PART, anchor: 'a_v0', axis_anchor: 'a_e0' },
      { part: PART, anchor: 'a_v1', axis_anchor: 'a_e0' },
    ])
  })

  it("an arc's mid-sweep point borrows the arc's normal", () => {
    expect(resolveCandidates([{ entityKey: ARC }], own, KINDS)).toEqual([
      { part: PART, anchor: 'a_arc' },
      { part: PART, anchor: 'a_arc_mid', axis_anchor: 'a_arc' },
    ])
  })

  it('a corner pixel stamps the vertex with the face behind it', () => {
    expect(resolveCandidates([{ entityKey: CORNER_VERT }, { entityKey: FACE }], own, KINDS)).toEqual([
      { part: PART, anchor: 'a_v0', axis_anchor: 'a_f0' },
      { part: PART, anchor: 'a_f0' },
    ])
  })

  it('leaves a point bare when no hit offers an axis', () => {
    expect(resolveCandidates([{ entityKey: CORNER_VERT }], own, KINDS)).toEqual([{ part: PART, anchor: 'a_v0' }])
  })

  it('never borrows across parts', () => {
    const other = assemblyEntityKey('other', 0, 'face', 0)
    const refs = { ...own, [other]: [{ part: 'other', anchor: 'b_f' }] }
    const kinds = { ...KINDS, other: { b_f: { kind: 'plane' as const } } }
    expect(resolveCandidates([{ entityKey: CORNER_VERT }, { entityKey: other }], refs, kinds)[0])
      .toEqual({ part: PART, anchor: 'a_v0' })
  })

  it('carries the source descriptor as axis_descriptor', () => {
    const descriptor = { geom_hash: '@u|f0', kind: 'plane', created_by: 'pad', point: [0, 0, 0] as [number, number, number] }
    const refs = { ...own, [FACE]: [{ part: PART, anchor: 'a_f0', anchor_descriptor: descriptor }] }
    expect(resolveCandidates([{ entityKey: CORNER_VERT }, { entityKey: FACE }], refs, KINDS)[0])
      .toEqual({ part: PART, anchor: 'a_v0', axis_anchor: 'a_f0', axis_descriptor: descriptor })
  })

  it('one corner under two faces keys apart', () => {
    const fromFace = resolveRevealCandidates([{ entityKey: FACE }], own, reveal, KINDS)
    const reveal2 = { ...reveal, [FACE_2]: [{ part: PART, anchor: 'a_f1' }, { part: PART, anchor: 'a_v0' }] }
    const fromFace2 = resolveRevealCandidates([{ entityKey: FACE_2 }], own, reveal2, KINDS)
    const corner1 = fromFace.find(ref => ref.anchor === 'a_v0')!
    const corner2 = fromFace2.find(ref => ref.anchor === 'a_v0')!
    expect(refKey(corner1)).not.toBe(refKey(corner2))
    expect(refFromKey(refKey(corner1))).toEqual({ part: PART, anchor: 'a_v0', axis_anchor: 'a_f0' })
    expect(refFromKey(`${PART}|a_v0`)).toEqual({ part: PART, anchor: 'a_v0' })
    expect(refFromKey('nopipe')).toBeUndefined()
  })

  it('never stamps an assembly built-in', () => {
    const top = assemblyBuiltinEntityKey(ASSEMBLY_TOP_ID)
    const refs = { ...own, [top]: [{ part: ASSEMBLY_HANDLE, anchor: ASSEMBLY_TOP_ID }] }
    expect(resolveCandidates([{ entityKey: top }, { entityKey: FACE }], refs, KINDS)[0])
      .toEqual({ part: ASSEMBLY_HANDLE, anchor: ASSEMBLY_TOP_ID })
  })
})
