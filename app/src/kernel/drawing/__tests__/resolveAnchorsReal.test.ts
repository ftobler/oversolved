// @vitest-environment node
//
// Anchor resolution is three-valued and never guesses (architecture R5). The
// Worker goes through the part's own `Repository.query` (the stored-pick entry)
// and answers the element's CURRENT minted query; ambiguity is the resolver's
// own `AmbiguousQueryError`, and a garbage string is unresolved.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { setSketchSolver, resetSketchSolver } from '../../features/sketch'
import { SharedHarness } from '../../occ/sharedHarness'
import { repoFromSnapshot } from '../../builderSnapshot'
import type { BuildState } from '../../types3d'
import type { PartResult } from '../../../types/cad'
import type { BodySourcePayload } from '../sourceTables'
import { resolveAnchors } from '../resolveAnchors'
import { fixtureSpecs, installProjectionKernel, oc, solveBytes } from './projectTestUtils'

describeReal('resolveAnchors (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
    installProjectionKernel()
  })

  function built(spec: Record<string, unknown>): {
    repo: ReturnType<typeof repoFromSnapshot>
    bodies: Record<string, BodySourcePayload>
    part: PartResult
  } {
    const response = h.run(spec)
    const state = response._build_state as BuildState
    const last = state.feature_order[state.feature_order.length - 1]
    const snapshot = state.checkpoints[last]?.repo_snapshot
    if (snapshot === undefined || snapshot === null) throw new Error('no repo snapshot')
    const bodies = response.bodies as Record<string, PartResult>
    return { repo: repoFromSnapshot(snapshot as Record<string, unknown>), bodies, part: bodies['body_ex1'] }
  }

  it('a fresh minted query resolves to itself', async () => {
    const { spec } = (await fixtureSpecs()).box
    const { repo, bodies, part } = built(spec)
    const queries = (part.edge_queries ?? []).filter((query) => query !== '')
    expect(queries.length).toBeGreaterThan(0)
    const answers = resolveAnchors(repo, bodies, queries)
    for (const answer of answers) {
      expect(answer.status, answer.query).toBe('resolved')
      expect(answer.minted, answer.query).toBe(answer.query)
    }
  })

  it('garbage and a parse failure resolve unresolved, never by geometry', async () => {
    const { spec } = (await fixtureSpecs()).box
    const { repo, bodies } = built(spec)
    for (const query of ['not-a-query', '?malformed', '?1;@u|e_missing:straightedge']) {
      const [answer] = resolveAnchors(repo, bodies, [query])
      expect(answer.status, query).toBe('unresolved')
      expect(answer.minted).toBeUndefined()
    }
  })

  it('a duplicated rim element is ambiguous, where the resolver throws AmbiguousQueryError', async () => {
    // A cap-circle rim query minted before an operation that splits the rim in
    // two: both pieces carry the same construction UUID, so the uuid tier has
    // two live hits and refuses to pick one.
    const { spec } = (await fixtureSpecs()).cylinder
    const { repo, bodies, part } = built(spec)
    const rim = (part.edge_queries ?? []).find((query) => query.includes('@u|'))
    expect(rim, 'the cylinder rim carries a minted query').toBeDefined()
    const uuid = /@u\|([^:@\s]+)/.exec(rim!)
    expect(uuid).not.toBeNull()

    const payload = { type: 'edge', body_id: 'body_ex1', edge_index: 0, uuid: uuid![1] }
    repo.registerAncestor(['@body_ex1', '@u|' + uuid![1]], payload, uuid![1])
    repo.registerAncestor(['@body_ex1', '@u|b_' + uuid![1]], { ...payload, edge_index: 1 }, uuid![1])

    const [answer] = resolveAnchors(repo, bodies, [rim!])
    expect(answer.status).toBe('ambiguous')
    expect(answer.minted).toBeUndefined()
  })
})
