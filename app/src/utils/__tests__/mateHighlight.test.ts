// Selecting a mate in the tree, or opening its editor, must highlight exactly
// the entities its refs resolve to, through the same entityMateRefs reverse
// lookup the pick chip uses. No viewport, no store: a mate def and the lookup
// in, a key set (and the persistent orbs) out.
//
// A shared anchor shows only its primary entity: the one whose own offered list
// leads with the ref. A mate names the picked entity, not every neighbour that
// happens to offer the same anchor.

import { describe, it, expect } from 'vitest'
import { entityKeysForMate, mateRefOverlay } from '@/utils/mateHighlight'
import { buildAnchorTable, type AnchorTable } from '@/utils/anchorGizmos'
import type { EntityMateRefs } from '@/utils/anchorCandidates'
import type { MateAnchorDescriptor, MateFeatureDef, MateRef } from '@/types/cad'

const PART_A = 'inst_a'
const PART_B = 'inst_b'

const ANCHORS: AnchorTable = buildAnchorTable({
  [PART_A]: {
    a_top: { kind: 'plane', point: [1, 2, 3], axis: [0, 0, 1] },
    a_side: { kind: 'plane', point: [4, 5, 6], axis: [1, 0, 0] },
  },
  [PART_B]: {
    b_bottom: { kind: 'plane', point: [0, 0, 0], axis: [0, 1, 0] },
  },
})

function mate(overrides: Partial<MateFeatureDef> = {}): MateFeatureDef {
  return {
    kind: 'fixed',
    ref_a: { part: PART_A, anchor: 'a_top' },
    ref_b: { part: PART_B, anchor: 'b_bottom' },
    ...overrides,
  }
}

describe('entityKeysForMate', () => {
  it('resolves both refs to their entity keys', () => {
    const refs: EntityMateRefs = {
      'A|0|face|0': [{ part: PART_A, anchor: 'a_top' }],
      'B|0|face|1': [{ part: PART_B, anchor: 'b_bottom' }],
      'B|0|face|2': [{ part: PART_B, anchor: 'unrelated' }],
    }
    const keys = entityKeysForMate(mate(), refs)
    expect(keys).toEqual(new Set(['A|0|face|0', 'B|0|face|1']))
  })

  it('a ref naming an anchor no entity offers contributes nothing', () => {
    const refs: EntityMateRefs = {
      'A|0|face|0': [{ part: PART_A, anchor: 'a_top' }],
    }
    // ref_b names an anchor the current bundle no longer has (stale mate).
    const keys = entityKeysForMate(mate({ ref_b: { part: PART_B, anchor: 'gone' } }), refs)
    expect(keys).toEqual(new Set(['A|0|face|0']))
  })

  it('a shared anchor highlights its primary owner, not every entity that offers it', () => {
    const refs: EntityMateRefs = {
      // The vertex leads with its own anchor and merely offers a_top second.
      'A|0|vertex|0': [{ part: PART_A, anchor: 'a_side' }, { part: PART_A, anchor: 'a_top' }],
      // The face leads with a_top, so it is the picked entity.
      'A|0|face|0': [{ part: PART_A, anchor: 'a_top' }],
      'B|0|face|1': [{ part: PART_B, anchor: 'b_bottom' }],
    }
    expect(entityKeysForMate(mate(), refs)).toEqual(new Set(['A|0|face|0', 'B|0|face|1']))
  })

  it('pins the tie-break: two leaders resolve to the first in table order', () => {
    // An impossible payload in practice (the miner disambiguates a shared id),
    // but the rule must still be deterministic rather than depend on Set order.
    const refs: EntityMateRefs = {
      'A|0|face|0': [{ part: PART_A, anchor: 'a_top' }],
      'A|0|face|1': [{ part: PART_A, anchor: 'a_top' }],
    }
    expect(entityKeysForMate(mate({ ref_b: { part: PART_B, anchor: 'gone' } }), refs))
      .toEqual(new Set(['A|0|face|0']))
  })

  it('returns an empty set when no mate is selected', () => {
    const refs: EntityMateRefs = {
      'A|0|face|0': [{ part: PART_A, anchor: 'a_top' }],
    }
    expect(entityKeysForMate(undefined, refs)).toEqual(new Set())
  })

  it('returns an empty set when neither ref resolves', () => {
    const refs: EntityMateRefs = {
      'A|0|face|0': [{ part: PART_A, anchor: 'other' }],
    }
    expect(entityKeysForMate(mate(), refs)).toEqual(new Set())
  })

  it('returns the same empty-set instance across calls with nothing to highlight', () => {
    // A caller memoizes its own useMemo on this return value; a fresh Set
    // every call would defeat that even though there is nothing new to draw.
    const refsA: EntityMateRefs = { 'A|0|face|0': [{ part: PART_A, anchor: 'other' }] }
    const refsB: EntityMateRefs = { 'B|0|face|0': [{ part: PART_B, anchor: 'other-still' }] }
    const noMate = entityKeysForMate(undefined, refsA)
    const staleMate = entityKeysForMate(mate(), refsB)
    expect(noMate).toBe(staleMate)
  })

  it('an empty ref contributes nothing rather than matching an empty offered ref', () => {
    const refs: EntityMateRefs = {
      'A|0|face|0': [{ part: '', anchor: '' }],
      'B|0|face|1': [{ part: PART_B, anchor: 'b_bottom' }],
    }
    expect(entityKeysForMate(mate({ ref_a: { part: '', anchor: '' } }), refs))
      .toEqual(new Set(['B|0|face|1']))
  })
})

describe('mateRefOverlay', () => {
  const REFS: EntityMateRefs = {
    'A|0|face|0': [{ part: PART_A, anchor: 'a_top' }],
    'B|0|face|1': [{ part: PART_B, anchor: 'b_bottom' }],
  }

  it('draws both refs: their entities split by slot, and one orb at each solved anchor', () => {
    const overlay = mateRefOverlay(mate(), REFS, ANCHORS)
    expect(overlay.entityKeysA).toEqual(new Set(['A|0|face|0']))
    expect(overlay.entityKeysB).toEqual(new Set(['B|0|face|1']))
    expect(overlay.gizmos.map(g => g.key)).toEqual([`${PART_A}|a_top`, `${PART_B}|b_bottom`])
    expect(overlay.gizmos.map(g => g.point)).toEqual([[1, 2, 3], [0, 0, 0]])
    expect(overlay.gizmos.map(g => g.slot)).toEqual(['a', 'b'])
    // Committed references, not hover candidates: the centre dot is selected.
    expect(overlay.gizmos.every(g => g.aimed)).toBe(true)
  })

  it('an empty slot draws nothing for that side', () => {
    const overlay = mateRefOverlay(mate({ ref_b: { part: '', anchor: '' } }), REFS, ANCHORS)
    expect(overlay.entityKeysA).toEqual(new Set(['A|0|face|0']))
    expect(overlay.entityKeysB.size).toBe(0)
    expect(overlay.gizmos.map(g => g.key)).toEqual([`${PART_A}|a_top`])
  })

  it('a stale ref draws nothing and does not throw', () => {
    const overlay = mateRefOverlay(mate({ ref_b: { part: PART_B, anchor: 'gone' } }), REFS, ANCHORS)
    expect(overlay.entityKeysA).toEqual(new Set(['A|0|face|0']))
    expect(overlay.entityKeysB.size).toBe(0)
    expect(overlay.gizmos.map(g => g.key)).toEqual([`${PART_A}|a_top`])
  })

  it('draws nothing at all when no ref resolves, and shares the empty overlay', () => {
    const nothing = mateRefOverlay(mate({
      ref_a: { part: PART_A, anchor: 'gone-a' },
      ref_b: { part: PART_B, anchor: 'gone-b' },
    }), REFS, ANCHORS)
    expect(nothing.gizmos).toEqual([])
    expect(nothing.entityKeysA.size).toBe(0)
    expect(nothing.entityKeysB.size).toBe(0)
    // Same shared instance as the no-mate case, so a caller's memo can skip.
    expect(nothing).toBe(mateRefOverlay(undefined, REFS, ANCHORS))
  })

  it('a shared anchor still draws one orb per ref but marks only the primary entity', () => {
    const refs: EntityMateRefs = {
      'A|0|vertex|0': [{ part: PART_A, anchor: 'a_side' }, { part: PART_A, anchor: 'a_top' }],
      'A|0|face|0': [{ part: PART_A, anchor: 'a_top' }],
      'B|0|face|1': [{ part: PART_B, anchor: 'b_bottom' }],
    }
    const overlay = mateRefOverlay(mate(), refs, ANCHORS)
    expect(overlay.entityKeysA).toEqual(new Set(['A|0|face|0']))
    expect(overlay.entityKeysB).toEqual(new Set(['B|0|face|1']))
    expect(overlay.gizmos.map(g => g.key)).toEqual([`${PART_A}|a_top`, `${PART_B}|b_bottom`])
  })

  it('one entity named by both refs lands in A only', () => {
    const refs: EntityMateRefs = {
      'A|0|face|0': [{ part: PART_A, anchor: 'a_top' }, { part: PART_A, anchor: 'a_side' }],
    }
    const overlay = mateRefOverlay(
      mate({ ref_b: { part: PART_A, anchor: 'a_side' } }), refs, ANCHORS,
    )
    expect(overlay.entityKeysA).toEqual(new Set(['A|0|face|0']))
    expect(overlay.entityKeysB.size).toBe(0)
    expect(overlay.gizmos.map(g => g.slot)).toEqual(['a', 'b'])
  })

  it('two slots naming one anchor draw a single A orb', () => {
    const overlay = mateRefOverlay(mate({ ref_b: { part: PART_A, anchor: 'a_top' } }), REFS, ANCHORS)
    expect(overlay.gizmos).toHaveLength(1)
    expect(overlay.gizmos[0].slot).toBe('a')
    expect(overlay.entityKeysA).toEqual(new Set(['A|0|face|0']))
    expect(overlay.entityKeysB.size).toBe(0)
  })

  it('re-finds a moved anchor through the descriptor table', () => {
    const moved: MateAnchorDescriptor = {
      geom_hash: '@u|moved', kind: 'plane', created_by: 'box', point: [7, 0, 0],
    }
    const descriptors = { [PART_A]: { a_moved: moved } }
    const anchors: AnchorTable = buildAnchorTable({
      [PART_A]: { a_moved: { kind: 'plane', point: [7, 0, 0], axis: [0, 0, 1] } },
    })
    const ref: MateRef = { part: PART_A, anchor: 'stale-id', anchor_descriptor: moved }
    const overlay = mateRefOverlay(
      mate({ ref_a: ref, ref_b: { part: '', anchor: '' } }), REFS, anchors, descriptors,
    )
    expect(overlay.gizmos.map(g => g.point)).toEqual([[7, 0, 0]])
  })
})

describe('descriptor-remapped refs', () => {
  // A rebuild re-minted the anchor after its geom_hash moved: the solve table
  // and the entity index name `a_now`, while the persisted mate still holds the
  // stale id. The descriptor is the identity both sides kept.
  const moved: MateAnchorDescriptor = {
    geom_hash: '@u|moved', kind: 'plane', created_by: 'box', point: [7, 0, 0],
  }
  const anchors: AnchorTable = buildAnchorTable({
    [PART_A]: { a_now: { kind: 'plane', point: [7, 0, 0], axis: [0, 0, 1] } },
  })
  const descriptors = { [PART_A]: { a_now: moved } }
  const stale: MateRef = { part: PART_A, anchor: 'stale-id', anchor_descriptor: moved }
  const current: MateRef = { part: PART_A, anchor: 'a_now', anchor_descriptor: moved }
  const refs: EntityMateRefs = {
    'A|0|face|0': [current],
    'A|0|face|1': [current],
  }

  it('resolves the picked entity through the descriptor while one id is stale', () => {
    const keys = entityKeysForMate(mate({ ref_a: stale, ref_b: { part: '', anchor: '' } }), refs)
    expect(keys).toEqual(new Set(['A|0|face|0']))
  })

  it('keys the orb on the resolved anchor id, so two slots naming it draw one', () => {
    const overlay = mateRefOverlay(mate({ ref_a: stale, ref_b: current }), refs, anchors, descriptors)
    expect(overlay.gizmos).toHaveLength(1)
    expect(overlay.gizmos[0].key).toBe(`${PART_A}|a_now`)
    expect(overlay.gizmos[0].ref.anchor).toBe('a_now')
    expect(overlay.gizmos[0].slot).toBe('a')
    expect(overlay.entityKeysA).toEqual(new Set(['A|0|face|0']))
    expect(overlay.entityKeysB.size).toBe(0)
  })
})
