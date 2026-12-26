// A `?` sketch-area pick resolves to the picked area or goes red; it never
// widens to every area (or every edge) of the sketch. These are the OCC-free
// guard paths: a dead pick throws before any geometry is built.

import { describe, it, expect } from 'vitest'
import { Repository, makeAncestryQuery } from '../../query'
import { solveExtrude } from '../extrude'
import { solveRevolve } from '../revolve'
import { solveSweep, orderedPathWorldEdges } from '../sweep'
import { solveWrap } from '../wrap'
import { resolveUpToTarget } from '../upTo'
import type { HandleTable } from '../../occ/handleTable'
import type { OccModule } from '../../occ/occTypes'
import type { PartSolid } from '../../types3d'

const DEAD = 'the picked area no longer exists; pick the area again'
const PLANE = { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1] }

const oc = null as unknown as OccModule
const scope = null as never
const table = null as unknown as HandleTable
const partStore: Record<string, PartSolid> = {}

function areaQuery(curves: string[], rank = 0): string {
  return makeAncestryQuery(
    [...curves.map((eid) => `@sk/${eid}`), `surface:${rank}`, '@sk'],
    'flatface',
  )
}

function line(id: string, x0: number, x1: number): Record<string, unknown> {
  return { kind: 'line', id, start: [x0, 0], end: [x1, 0] }
}

/** Only the surviving area remains; the picked area lost curve `gone`. */
function repoWithOneArea(): Repository {
  const repo = new Repository()
  repo.register('_pt_sk', { ...PLANE })
  repo.register('_topo_sk', {
    surfaces: [{
      query: areaQuery(['kept1', 'kept2'], 0),
      boundary: [line('kept1', 0, 5), line('kept2', 5, 10)],
    }],
    edges: [
      { entity_id: 'kept1', edge_index: 0, ...line('kept1', 0, 5) },
      { entity_id: 'kept2', edge_index: 1, ...line('kept2', 5, 10) },
      { entity_id: 'extra', edge_index: 2, ...line('extra', 20, 30) },
    ],
  })
  return repo
}

const deadPick = areaQuery(['kept1', 'kept2', 'gone'], 0)

describe('a dead sketch area pick goes red in every profile leaf', () => {
  it('extrude', () => {
    expect(() => solveExtrude(
      oc, scope, table,
      { id: 'ex', extrude: { sketch: [deadPick], distance: 2, operation: 'new' } },
      repoWithOneArea(), partStore,
    )).toThrow(DEAD)
  })

  it('revolve', () => {
    expect(() => solveRevolve(
      oc, scope, table,
      { id: 'rv', revolve: { sketch: [deadPick], angle: 90, axis: '@builtin_plane_front' } },
      repoWithOneArea(), partStore,
    )).toThrow(DEAD)
  })

  it('sweep profile', () => {
    expect(() => solveSweep(
      oc, scope, table,
      { id: 'sw', sweep: { sketch: [deadPick], path: '@sk/kept1' } },
      repoWithOneArea(), partStore,
    )).toThrow(DEAD)
  })

  it('wrap profile', () => {
    expect(() => solveWrap(
      oc, scope, table,
      { id: 'wr', wrap: { sketch: [deadPick], height: 1, operation: 'add' } },
      repoWithOneArea(), partStore,
    )).toThrow(DEAD)
  })
})

describe('a dead sketch area pick goes red in the other readers', () => {
  it('an up_to target does not recover to another area through the partial tier', () => {
    const repo = repoWithOneArea()
    repo.registerAncestor(['@sk/kept1', '@sk/kept2', 'surface:0', '@sk'], {
      type: 'flatface', origin: [0, 0, 0], normal: [0, 0, 1], sketch_id: 'sk',
    })
    expect(resolveUpToTarget(oc, scope, table, deadPick, [0, 0, 1], repo, partStore)).toBeNull()
  })

  it('a sweep path pick goes red rather than taking the whole sketch', () => {
    expect(() => orderedPathWorldEdges([deadPick], repoWithOneArea()))
      .toThrow(DEAD)
  })

  it('dedupes an area boundary edge also picked by entity ref', () => {
    const repo = repoWithOneArea()
    const live = areaQuery(['kept1', 'kept2'], 0)
    const [chain] = orderedPathWorldEdges([live, 'entity:sk:kept1'], repo)
    expect(chain).toHaveLength(2)
  })

  it('a live sweep path area pick takes only that area boundary, not every sketch edge', () => {
    const repo = repoWithOneArea()
    const live = areaQuery(['kept1', 'kept2'], 0)
    const [chain] = orderedPathWorldEdges([live], repo)
    expect(chain).toHaveLength(2)
    expect(chain.every((edge) => edge.edge.entity_id === undefined || edge.edge.entity_id !== 'extra')).toBe(true)
    for (const edge of chain) {
      const xs = [edge.edge.start as number[], edge.edge.end as number[]].map((p) => p[0])
      expect(Math.max(...xs)).toBeLessThan(15)
    }
  })
})
