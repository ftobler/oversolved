import { describe, it, expect } from 'vitest'
import {
  TILE_HIDE_DELAY_MS,
  TILE_SHOW_DELAY_MS,
  canvasHoverSources,
  createTileReveal,
  jointHasSource,
  jointSourceIds,
  nextTileDeadline,
  selectedConstraintKeys,
  selectionSources,
  tileRevealStep,
  visibleTileJoints,
  type TileRevealState,
} from '@/components/Geometry3D/tileReveal'

// A fake wall clock: the machine only ever compares the numbers it is handed,
// so the tests never wait and never touch a real timer.
class Clock {
  now = 0
  advance(ms: number): number {
    this.now += ms
    return this.now
  }
  enter(joint: string, state: TileRevealState): TileRevealState {
    return tileRevealStep(state, { type: 'sourceEnter', joint, now: this.now })
  }
  leave(joint: string, state: TileRevealState): TileRevealState {
    return tileRevealStep(state, { type: 'sourceLeave', joint, now: this.now })
  }
  enterTile(joint: string, state: TileRevealState): TileRevealState {
    return tileRevealStep(state, { type: 'tileEnter', joint, now: this.now })
  }
  leaveTile(joint: string, state: TileRevealState): TileRevealState {
    return tileRevealStep(state, { type: 'tileLeave', joint, now: this.now })
  }
  tick(state: TileRevealState, ms: number): TileRevealState {
    return tileRevealStep(state, { type: 'tick', now: this.advance(ms) })
  }
}

function shown(state: TileRevealState, joint = 'j1'): boolean {
  return visibleTileJoints(state).has(joint)
}

describe('constraint tile reveal clock', () => {
  it('shows a joint 500 ms after the pointer enters a source, not before', () => {
    const clock = new Clock()
    let state = clock.enter('j1', createTileReveal())
    expect(shown(state)).toBe(false)
    expect(nextTileDeadline(state)).toBe(TILE_SHOW_DELAY_MS)

    state = clock.tick(state, TILE_SHOW_DELAY_MS - 1)
    expect(shown(state)).toBe(false)

    state = clock.tick(state, 1)
    expect(shown(state)).toBe(true)
    expect(nextTileDeadline(state)).toBeNull()
  })

  it('never shows a joint whose source was left before the delay elapsed', () => {
    const clock = new Clock()
    let state = clock.enter('j1', createTileReveal())
    state = clock.tick(state, 200)
    state = clock.leave('j1', state)
    expect(shown(state)).toBe(false)
    expect(nextTileDeadline(state)).toBeNull()

    state = clock.tick(state, 10_000)
    expect(shown(state)).toBe(false)
  })

  it('keeps a joint shown while the pointer rests on its source', () => {
    const clock = new Clock()
    let state = clock.enter('j1', createTileReveal())
    state = clock.tick(state, TILE_SHOW_DELAY_MS)
    for (let i = 0; i < 60; i += 1) state = clock.tick(state, 1000)
    expect(shown(state)).toBe(true)
    expect(nextTileDeadline(state)).toBeNull()
  })

  it('hides 3000 ms after the pointer leaves the source', () => {
    const clock = new Clock()
    let state = clock.enter('j1', createTileReveal())
    state = clock.tick(state, TILE_SHOW_DELAY_MS)
    state = clock.leave('j1', state)
    expect(shown(state)).toBe(true)
    expect(nextTileDeadline(state)).toBe(TILE_SHOW_DELAY_MS + TILE_HIDE_DELAY_MS)

    state = clock.tick(state, TILE_HIDE_DELAY_MS - 1)
    expect(shown(state)).toBe(true)

    state = clock.tick(state, 1)
    expect(shown(state)).toBe(false)
  })

  it('restarts the 3000 ms when the pointer visits a tile and leaves it again', () => {
    const clock = new Clock()
    let state = clock.enter('j1', createTileReveal())
    state = clock.tick(state, TILE_SHOW_DELAY_MS)
    state = clock.leave('j1', state)

    state = clock.tick(state, 2000)
    state = clock.enterTile('j1', state)
    // A pointer on a tile holds the joint indefinitely.
    state = clock.tick(state, 10_000)
    expect(shown(state)).toBe(true)

    state = clock.leaveTile('j1', state)
    state = clock.tick(state, TILE_HIDE_DELAY_MS - 1)
    expect(shown(state)).toBe(true)
    state = clock.tick(state, 1)
    expect(shown(state)).toBe(false)
  })

  it('hands over from the source to a tile without starting a hide', () => {
    const clock = new Clock()
    let state = clock.enter('j1', createTileReveal())
    state = clock.tick(state, TILE_SHOW_DELAY_MS)
    state = clock.leave('j1', state)
    state = clock.tick(state, 100)
    state = clock.enterTile('j1', state)
    expect(nextTileDeadline(state)).toBeNull()

    state = clock.tick(state, 10_000)
    expect(shown(state)).toBe(true)
  })

  it('runs one clock per joint', () => {
    const clock = new Clock()
    let state = clock.enter('a', createTileReveal())
    state = clock.tick(state, 250)
    state = clock.enter('b', state)

    state = clock.tick(state, 250)  // a at 500
    expect(shown(state, 'a')).toBe(true)
    expect(shown(state, 'b')).toBe(false)

    state = clock.tick(state, 250)  // b at 750
    expect(shown(state, 'b')).toBe(true)

    state = clock.leave('a', state)
    state = clock.tick(state, TILE_HIDE_DELAY_MS)
    expect(shown(state, 'a')).toBe(false)
    // b is still held by its source, so a's expiry cannot take it.
    expect(shown(state, 'b')).toBe(true)
  })

  it('resets every pending and shown joint when the geometry goes stale', () => {
    const clock = new Clock()
    let state = clock.enter('pending', createTileReveal())
    state = clock.enter('shown', { joints: state.joints })
    state = clock.tick(state, TILE_SHOW_DELAY_MS)
    expect(shown(state, 'shown')).toBe(true)

    state = tileRevealStep(state, { type: 'reset' })
    expect(visibleTileJoints(state).size).toBe(0)
    expect(nextTileDeadline(state)).toBeNull()
  })
})

describe('joint source id mapping', () => {
  it('maps a canvas entity hover to the bare entity id', () => {
    const sources = canvasHoverSources('S1', 'entity:S1:L1', null, null)
    expect([...sources.entityIds]).toEqual(['L1'])
    expect(sources.vertexIds.size).toBe(0)
    expect(sources.anchor).toBeNull()
  })

  it('maps a canvas vertex hover to its entity and its vertex marker', () => {
    const sources = canvasHoverSources('S1', null, 'vertex:S1:L1:start', [2, 3])
    expect([...sources.entityIds]).toEqual(['L1'])
    expect([...sources.vertexIds]).toEqual(['L1:start'])
    expect(sources.anchor).toEqual([2, 3])
  })

  it('keeps a colon inside an entity id when splitting a vertex id', () => {
    const sources = canvasHoverSources('S1', null, 'vertex:S1:l:1:start', null)
    expect([...sources.entityIds]).toEqual(['l:1'])
    expect([...sources.vertexIds]).toEqual(['l:1:start'])
  })

  it('ignores the hover of another sketch and every non-geometry id', () => {
    const sources = canvasHoverSources('S1', 'entity:S2:L1', 'vertex:S2:L1:start', null)
    expect(sources.entityIds.size).toBe(0)
    expect(sources.vertexIds.size).toBe(0)
  })

  it('maps a selection of entities, vertices and constraints', () => {
    const selection = new Set(['entity:S1:L1', 'vertex:S1:L1:start', 'constraint:S1:c1', '@child'])
    const sources = selectionSources('S1', selection)
    expect([...sources.entityIds]).toEqual(['L1'])
    expect([...sources.vertexIds]).toEqual(['L1:start'])
    expect([...selectedConstraintKeys('S1', selection)]).toEqual(['c1'])
    // A selected constraint reveals its own joint by key, never as geometry.
    expect([...selectedConstraintKeys('S1', new Set(['constraint:S2:c1']))]).toEqual([])
  })

  it('splits a tile highlight set into entities and vertex markers', () => {
    const isSketchEntity = (id: string) => id === 'l:1' || id === 'L2'
    const sources = jointSourceIds(['l:1', 'L2', 'L2:start'], ['anchor1'], isSketchEntity)
    // `l:1` is a real entity row despite its colon; `L2:start` is a vertex of L2.
    expect(sources.entityIds).toEqual(['anchor1', 'l:1', 'L2'])
    expect(sources.vertexIds).toEqual(['L2:start'])
  })

  it('matches a joint by entity, by vertex marker, or by anchor position', () => {
    const joint = { key: 'j', entityIds: ['L1'], vertexIds: ['L1:start'], at: [10, 5] as const }
    expect(jointHasSource(joint, canvasHoverSources('S1', 'entity:S1:L1', null, null))).toBe(true)
    expect(jointHasSource(joint, canvasHoverSources('S1', null, 'vertex:S1:L1:start', null))).toBe(true)
    // A joint anchored on the hovered point counts even when its highlight set
    // names only the whole entity.
    expect(jointHasSource(joint, canvasHoverSources('S1', null, 'vertex:S1:L2:end', [10, 5]))).toBe(true)
    expect(jointHasSource(joint, canvasHoverSources('S1', 'entity:S1:L9', null, null))).toBe(false)
  })
})
