// The per-part freedom the mate solver reports (MTR6 `free_dof`) as it lands on
// the solve status: per handle on a measured solve, absent when not measured,
// and derived without the solver when no mate holds anything.
import { describe, it, expect, beforeEach } from 'vitest'
import 'fake-indexeddb/auto'
import { solveAssembly, encodeMateInput, decodeMateOutput } from '../solveAssembly'
import { bundleCachePut } from '../bundleCache'
import { makeRelay, makeBundle, makeEchoSolver, identityTransform, translationTransform, freshDb } from '../solveAssemblyTestUtils'

beforeEach(() => { freshDb() })

async function twoParts(fixedFirst: boolean) {
  const { relay, partDocs } = makeRelay()
  partDocs.set('doc-a', { kind: 'part', features: [] })
  partDocs.set('doc-b', { kind: 'part', features: [] })
  await bundleCachePut(makeBundle('doc-a', '1'))
  await bundleCachePut(makeBundle('doc-b', '1'))
  const parts = [
    { handle: 'p1', doc_id: 'doc-a', transform: identityTransform(), fixed: fixedFirst },
    { handle: 'p2', doc_id: 'doc-b', transform: translationTransform(5, 0, 0) },
  ]
  return { relay, parts, hashes: { 'doc-a': '1', 'doc-b': '1' } }
}

const SPHERICAL = [
  { id: 'm1', kind: 'spherical', ref_a: { part: 'p1', anchor: 'a1' }, ref_b: { part: 'p2', anchor: 'a1' } },
]

describe('per-part freedom', () => {
  it('decodes one free_dof byte per body after the moved bytes', () => {
    const encoded = encodeMateInput(2, new Float64Array(14), new Uint8Array([1]), [])
    const decoded = decodeMateOutput(makeEchoSolver([0, 3])(encoded), 14)
    expect([...decoded.freeDof]).toEqual([0, 3])
    // The diagnostics still follow it: the extra bytes did not shift them.
    expect(decoded.rank).toBe(13)
    expect(decoded.dof).toBe(1)
  })

  it('lands the measured freedom per handle', async () => {
    const { relay, parts, hashes } = await twoParts(true)
    const result = await solveAssembly(parts, hashes, SPHERICAL, relay, makeEchoSolver([0, 3]))
    expect(result.status.freeDof).toEqual({ p1: 0, p2: 3 })
  })

  it('leaves out a body the solver did not measure', async () => {
    const { relay, parts, hashes } = await twoParts(true)
    const result = await solveAssembly(parts, hashes, SPHERICAL, relay, makeEchoSolver([0]))
    expect(result.status.freeDof).toEqual({ p1: 0 })
  })

  it('gives every unmated part all six and a fixed one none, without a solve', async () => {
    const { relay, parts, hashes } = await twoParts(true)
    const result = await solveAssembly(parts, hashes, [], relay, makeEchoSolver())
    expect(result.status.verdict).toBe('none')
    expect(result.status.freeDof).toEqual({ p1: 0, p2: 6 })
  })

  it('measures nothing when the solver is unavailable', async () => {
    const { relay, parts, hashes } = await twoParts(false)
    const result = await solveAssembly(parts, hashes, SPHERICAL, relay, null)
    expect(result.status.verdict).toBe('unavailable')
    expect(result.status.freeDof).toBeUndefined()
  })

  it('measures nothing when the solver reply is refused', async () => {
    const { relay, parts, hashes } = await twoParts(false)
    const bad = () => new Uint8Array([0xff, 0xff, 0xff, 0xff])
    const result = await solveAssembly(parts, hashes, SPHERICAL, relay, bad)
    expect(result.status.verdict).toBe('failed')
    expect(result.status.freeDof).toBeUndefined()
  })
})
