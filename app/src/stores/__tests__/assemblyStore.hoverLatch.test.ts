// Shift freezes the hovered anchor set so the cursor can travel onto one orb
// and click it. The latch must survive readbacks, drop on Shift up, clearHover
// and a re-solve, and pickOrb must aim the clicked orb with the frozen set as
// its cycle candidates.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import type { AssemblySolveResult } from '@/stores/assemblyStore'
import { assemblyEntityKey, type EntityMateRefs } from '@/utils/anchorCandidates'

const PART = 'p1'
const VERT = assemblyEntityKey(PART, 0, 'vertex', 0)
const EDGE = assemblyEntityKey(PART, 0, 'edge', 0)
const FACE = assemblyEntityKey(PART, 0, 'face', 0)

const ENTITY_MATE_REFS: EntityMateRefs = {
  [VERT]: [{ part: PART, anchor: 'a_v' }],
  [EDGE]: [{ part: PART, anchor: 'a_e' }],
  [FACE]: [{ part: PART, anchor: 'a_f' }],
}

const SOLVE_RESULT: AssemblySolveResult = {
  transforms: {}, parts: {}, edgeCurves: {}, entityMateRefs: ENTITY_MATE_REFS, localAnchors: {},
  pickGeometry: [], solveStatus: null,
}

/** Resolver order at a corner: vertex wins, then the edge, then the face. */
const CORNER_HITS = [{ entityKey: VERT }, { entityKey: EDGE }, { entityKey: FACE }]

const { getState } = useAssemblyStore

beforeEach(() => {
  getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  getState().setActiveMateField(null)
  getState().clearPickCandidates()
  getState().setSolveResult(SOLVE_RESULT)
})

describe('assemblyStore Shift hover latch', () => {
  it('freezes hoverHits against later setHoverHits and unlatching resumes updates', () => {
    getState().setHoverHits(CORNER_HITS, false)
    getState().setHoverLatch(true)
    expect(getState().hoverLatched).toBe(true)

    getState().setHoverHits([{ entityKey: FACE }], true)
    expect(getState().hoverHits.map(h => h.entityKey)).toEqual([VERT, EDGE, FACE])

    getState().setHoverLatch(false)
    expect(getState().hoverLatched).toBe(false)
    getState().setHoverHits([{ entityKey: FACE }], false)
    expect(getState().hoverHits.map(h => h.entityKey)).toEqual([FACE])
  })

  it('Shift down with empty hits does not latch; the first non-empty hover latches', () => {
    getState().setHoverHits([], false)
    getState().setHoverLatch(true)
    expect(getState().hoverLatched).toBe(false)

    getState().setHoverHits([{ entityKey: FACE }], true)
    expect(getState().hoverLatched).toBe(true)
    expect(getState().hoverHits.map(h => h.entityKey)).toEqual([FACE])

    getState().setHoverHits([{ entityKey: EDGE }], true)
    expect(getState().hoverHits.map(h => h.entityKey)).toEqual([FACE])
  })

  it('setHoverHits with Shift on a non-empty set latches it without a separate key event', () => {
    getState().setHoverHits(CORNER_HITS, true)
    expect(getState().hoverLatched).toBe(true)
    expect(getState().hoverHits.map(h => h.entityKey)).toEqual([VERT, EDGE, FACE])
  })

  it('setHoverHits without Shift leaves the latch false', () => {
    getState().setHoverHits(CORNER_HITS, false)
    expect(getState().hoverLatched).toBe(false)
  })

  it('clearHover drops the latch with the hover', () => {
    getState().setHoverHits(CORNER_HITS, false)
    getState().setHoverLatch(true)
    getState().setHoveredOrbKey(`${PART}|a_v`)
    getState().clearHover()
    expect(getState().hoverHits).toEqual([])
    expect(getState().hoverLatched).toBe(false)
    expect(getState().hoveredOrbKey).toBeNull()
  })

  it('setSolveResult drops the latch with the positional hover hits', () => {
    getState().setHoverHits(CORNER_HITS, false)
    getState().setHoverLatch(true)
    getState().setSolveResult(SOLVE_RESULT)
    expect(getState().hoverHits).toEqual([])
    expect(getState().hoverLatched).toBe(false)
    expect(getState().hoveredOrbKey).toBeNull()
  })

  it('disarming the mate field clears the latch and the hovered orb key', () => {
    getState().setActiveMateField({ featureId: 'm1', field: 'ref_a' })
    getState().setHoverHits(CORNER_HITS, false)
    getState().setHoverLatch(true)
    getState().setHoveredOrbKey(`${PART}|a_v`)
    getState().setActiveMateField(null)
    expect(getState().hoverLatched).toBe(false)
    expect(getState().hoveredOrbKey).toBeNull()
  })

  it('setSolveResult replaces entityRevealRefs together with entityMateRefs', () => {
    const reveal: EntityMateRefs = {
      [FACE]: [{ part: PART, anchor: 'a_v' }, { part: PART, anchor: 'a_f' }],
    }
    getState().setSolveResult({ ...SOLVE_RESULT, entityRevealRefs: reveal })
    expect(getState().entityMateRefs).toBe(ENTITY_MATE_REFS)
    expect(getState().entityRevealRefs).toBe(reveal)
    getState().setSolveResult(SOLVE_RESULT)
    expect(getState().entityRevealRefs).toEqual({})
  })

  it('unlatching clears the hovered orb highlight', () => {
    getState().setHoverHits(CORNER_HITS, false)
    getState().setHoverLatch(true)
    getState().setHoveredOrbKey(`${PART}|a_e`)
    expect(getState().hoveredOrbKey).toBe(`${PART}|a_e`)
    getState().setHoverLatch(false)
    expect(getState().hoveredOrbKey).toBeNull()
  })
})

describe('assemblyStore pickOrb', () => {
  it('aims the given ref with the latched set as candidates and is idempotent on a repeat', () => {
    getState().setHoverHits(CORNER_HITS, false)
    getState().setHoverLatch(true)

    getState().pickOrb(`${PART}|a_e`)
    expect(getState().pickCandidates.map(c => c.anchor)).toEqual(['a_v', 'a_e', 'a_f'])
    expect(getState().pickIndex).toBe(1)
    expect(getState().activePickCandidate()).toEqual({ part: PART, anchor: 'a_e' })

    const listener = vi.fn()
    const unsubscribe = useAssemblyStore.subscribe(listener)
    getState().pickOrb(`${PART}|a_e`)
    unsubscribe()
    expect(getState().pickIndex).toBe(1)
    expect(listener).not.toHaveBeenCalled()
  })

  it('pickOrb on a corner orb of a revealed face aims it with the drawn set as candidates', () => {
    getState().setSolveResult({
      ...SOLVE_RESULT,
      entityRevealRefs: {
        [FACE]: [
          { part: PART, anchor: 'a_v' },
          { part: PART, anchor: 'a_e' },
          { part: PART, anchor: 'a_f' },
        ],
      },
    })
    getState().setHoverHits([{ entityKey: FACE }], false)
    getState().setHoverLatch(true)

    getState().pickOrb(`${PART}|a_v`)

    expect(getState().pickCandidates.map(c => c.anchor)).toEqual(['a_v', 'a_e', 'a_f'])
    expect(getState().pickIndex).toBe(0)
    expect(getState().activePickCandidate()).toEqual({ part: PART, anchor: 'a_v' })
  })

  it('a click off the latched set with no live anchor is a no-op', () => {
    getState().setHoverHits(CORNER_HITS, false)
    getState().setHoverLatch(true)
    getState().pickOrb(`${PART}|ghost`)
    expect(getState().pickCandidates).toEqual([])
    expect(getState().pickIndex).toBe(-1)
  })

  it('aims a committed orb outside the latched hover candidates as its own ref', () => {
    useAssemblyStore.setState({
      localAnchors: {
        [PART]: {
          a_v: { kind: 'point', point: [1, 1, 1], axis: [0, 0, 1] },
          a_e: { kind: 'line', point: [1, 1, 0], axis: [1, 0, 0] },
          a_f: { kind: 'plane', point: [1, 0, 0], axis: [0, 1, 0] },
          a_committed: { kind: 'plane', point: [2, 0, 0], axis: [0, 1, 0] },
        },
      },
    })
    getState().setHoverHits(CORNER_HITS, false)
    getState().setHoverLatch(true)
    getState().pickOrb(`${PART}|a_committed`)
    expect(getState().pickCandidates).toEqual([{ part: PART, anchor: 'a_committed' }])
    expect(getState().pickIndex).toBe(0)

    // The orb's own ref keeps its descriptors (and borrowed axis) on the re-aim.
    const descriptor = { geom_hash: '@u|c', kind: 'point', created_by: 'pad', point: [1, 1, 1] as [number, number, number] }
    const committed = {
      part: PART, anchor: 'a_v', anchor_descriptor: descriptor,
      axis_anchor: 'a_committed', axis_descriptor: { ...descriptor, kind: 'plane' },
    }
    getState().pickOrb(`${PART}|a_v|a_committed`, committed)
    expect(getState().pickCandidates).toEqual([committed])
  })

  it('refreshes a stale candidate set even when the clicked ref is already aimed', () => {
    getState().setPickFromHits([{ entityKey: FACE }])
    expect(getState().pickCandidates.map(c => c.anchor)).toEqual(['a_f'])
    getState().setHoverHits(CORNER_HITS, false)
    getState().setHoverLatch(true)

    getState().pickOrb(`${PART}|a_f`)

    expect(getState().pickCandidates.map(c => c.anchor)).toEqual(['a_v', 'a_e', 'a_f'])
    expect(getState().pickIndex).toBe(2)
  })

  it('repeated clicks on coincident orbs cycle through them', () => {
    useAssemblyStore.setState({
      localAnchors: {
        [PART]: {
          a_v: { kind: 'point', point: [1, 1, 1], axis: [0, 0, 1] },
          a_e: { kind: 'line', point: [1, 1, 1], axis: [1, 0, 0] },
          a_f: { kind: 'plane', point: [2, 2, 2], axis: [0, 1, 0] },
        },
      },
    })
    getState().setHoverHits(CORNER_HITS, false)
    getState().setHoverLatch(true)

    // The corner's orb carries the edge's axis (the first hit behind it with
    // one), and its key says so.
    const corner = { part: PART, anchor: 'a_v', axis_anchor: 'a_e' }
    getState().pickOrb(`${PART}|a_v|a_e`)
    expect(getState().pickIndex).toBe(0)
    expect(getState().activePickCandidate()).toEqual(corner)

    getState().pickOrb(`${PART}|a_v|a_e`)
    expect(getState().pickIndex).toBe(1)
    expect(getState().activePickCandidate()).toEqual({ part: PART, anchor: 'a_e' })

    getState().pickOrb(`${PART}|a_v|a_e`)
    expect(getState().pickIndex).toBe(0)
    expect(getState().activePickCandidate()).toEqual(corner)
  })

  it('pickOrb on a corner of a hovered face commits the corner with the face axis', () => {
    useAssemblyStore.setState({
      localAnchors: {
        [PART]: {
          a_v: { kind: 'point', point: [1, 1, 1], axis: [0, 0, 1] },
          a_e: { kind: 'line', point: [1, 0, 1], axis: [1, 0, 0] },
          a_f: { kind: 'plane', point: [2, 2, 2], axis: [0, 1, 0] },
        },
      },
      entityRevealRefs: {
        ...ENTITY_MATE_REFS,
        [FACE]: [{ part: PART, anchor: 'a_f' }, { part: PART, anchor: 'a_e' }, { part: PART, anchor: 'a_v' }],
      },
    })
    getState().setHoverHits([{ entityKey: FACE }], false)
    getState().setHoverLatch(true)

    getState().pickOrb(`${PART}|a_v|a_f`)
    expect(getState().activePickCandidate()).toEqual({ part: PART, anchor: 'a_v', axis_anchor: 'a_f' })
    // An edge midpoint picked from the face takes the face normal too.
    getState().pickOrb(`${PART}|a_e|a_f`)
    expect(getState().activePickCandidate()).toEqual({ part: PART, anchor: 'a_e', axis_anchor: 'a_f' })
  })
})
