import { describe, it, expect, beforeEach } from 'vitest'
import 'fake-indexeddb/auto'
import { solveAssembly } from '../solveAssembly'
import { bundleCachePut } from '../bundleCache'
import {
  freshDb, identityTransform, makeBundle, makeEchoSolver, makeRelay,
} from '../solveAssemblyTestUtils'

// The rebuild button's label and popover read the last solve's measured phases,
// so the solve must record every part instance (loaded, cold-built or failed)
// and the shared mate phase.
describe('solveAssembly timings', () => {
  beforeEach(() => { freshDb() })

  it('times every part instance and the mate phase', async () => {
    const { relay, partDocs } = makeRelay()
    partDocs.set('doc-cold', { kind: 'part', features: [] })
    await bundleCachePut(makeBundle('doc-cached', '1'))

    const parts = [
      { handle: 'pCached', doc_id: 'doc-cached', transform: identityTransform() },
      { handle: 'pCold', doc_id: 'doc-cold', transform: identityTransform() },
      // No doc and no bundle: the load fails, but its time is still recorded so
      // the popover has a row for the part the user sees.
      { handle: 'pFail', doc_id: 'doc-missing', transform: identityTransform() },
    ]
    const mates = [{
      id: 'm1', kind: 'spherical',
      ref_a: { part: 'pCached', anchor: 'a1' },
      ref_b: { part: 'pCold', anchor: 'a2' },
    }]

    const result = await solveAssembly(
      parts,
      { 'doc-cached': '1', 'doc-cold': '1', 'doc-missing': '1' },
      mates,
      relay,
      makeEchoSolver(),
    )

    const timings = result.status.timings
    expect(timings).toBeDefined()
    expect(Object.keys(timings!.parts).sort()).toEqual(['pCached', 'pCold', 'pFail'])
    for (const ms of Object.values(timings!.parts)) {
      expect(Number.isFinite(ms)).toBe(true)
      expect(ms).toBeGreaterThanOrEqual(0)
    }
    // Only the bundle that came out of the cache is a cache hit; the cold
    // rebuild and the failed load are not.
    expect(timings!.cached).toEqual(['pCached'])
    expect(Number.isFinite(timings!.mates)).toBe(true)
    expect(timings!.mates).toBeGreaterThanOrEqual(0)
    // A build failure is still a failed part, not a silently missing row.
    expect(result.status.parts.pFail?.failed).toBe(true)
  })

  it('still times the mate phase when no mate is solvable', async () => {
    const { relay } = makeRelay()
    await bundleCachePut(makeBundle('doc-a', '1'))

    const result = await solveAssembly(
      [{ handle: 'p1', doc_id: 'doc-a', transform: identityTransform() }],
      { 'doc-a': '1' },
      [],
      relay,
      null,
    )

    expect(result.status.timings?.mates).toBeGreaterThanOrEqual(0)
    expect(result.status.timings?.parts.p1).toBeGreaterThanOrEqual(0)
  })
})
