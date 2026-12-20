// Solve-level regression for the derived cache recency rules: a 40-part
// assembly above the old 32-document cap must warm once and then solve with
// zero bundle builds, and editing one part rebuilds exactly that part. The
// working-set pin is exercised below the count cap so the solve itself, not
// only the raised backstop, keeps all 40 documents cached.

import { describe, it, expect, beforeEach } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { solveAssembly } from '../solveAssembly'
import { resetBundleDbConnection, setBundleCacheLimitsForTest } from '../bundleCache'
import { makeBundle, identityTransform } from '../solveAssemblyTestUtils'
import type { RelayService } from '../worker/solverProtocol'

const PART_COUNT = 40

function freshDb(): void {
  globalThis.indexedDB = new IDBFactory()
  setBundleCacheLimitsForTest(null)
  resetBundleDbConnection()
}

function relayWithBuildCounter(): { relay: RelayService; builds: () => string[] } {
  const built: string[] = []
  return {
    relay: {
      requestPartDoc: async () => ({ kind: 'part', features: [] }),
      requestBuildBundle: async (docId: string, contentHash: string) => {
        built.push(`${docId}@${contentHash}`)
        return makeBundle(docId, contentHash)
      },
    },
    builds: () => built,
  }
}

function parts(): { handle: string; doc_id: string; transform: ReturnType<typeof identityTransform> }[] {
  return Array.from({ length: PART_COUNT }, (_, i) => ({
    handle: `p${i}`,
    doc_id: `part-${i}`,
    transform: identityTransform(),
  }))
}

function hashes(overrides: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i < PART_COUNT; i++) out[`part-${i}`] = 'h1'
  return { ...out, ...overrides }
}

describe('solveAssembly derived cache working set', () => {
  beforeEach(freshDb)

  it('a 40-part assembly builds nothing on the second and third full solves, and one part edit builds one', async () => {
    const { relay, builds } = relayWithBuildCounter()
    const docParts = parts()

    await solveAssembly(docParts, hashes(), [], relay, null)
    expect(builds()).toHaveLength(PART_COUNT)

    const first = builds().length
    await solveAssembly(docParts, hashes(), [], relay, null)
    expect(builds().length - first).toBe(0)

    const second = builds().length
    await solveAssembly(docParts, hashes(), [], relay, null)
    expect(builds().length - second).toBe(0)

    const beforeEdit = builds().length
    await solveAssembly(docParts, hashes({ 'part-20': 'h2' }), [], relay, null)
    expect(builds().slice(beforeEdit)).toEqual(['part-20@h2'])
  })

  it('pins the whole 40-part working set even when the doc cap is smaller than the assembly', async () => {
    setBundleCacheLimitsForTest({ maxDocs: 8 })
    const { relay, builds } = relayWithBuildCounter()
    const docParts = parts()

    await solveAssembly(docParts, hashes(), [], relay, null)
    expect(builds()).toHaveLength(PART_COUNT)
    const afterFirst = builds().length
    await solveAssembly(docParts, hashes(), [], relay, null)
    expect(builds().length - afterFirst).toBe(0)
    expect(await solveAssembly(docParts, hashes(), [], relay, null).then(() => builds().length)).toBe(PART_COUNT)
  })
})
