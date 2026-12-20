// The main-thread derive closure walk: dependency order, missing sources,
// non-part sources, the cycle backstop and the bound-source refusal phrases.
import { describe, it, expect } from 'vitest'
import { collectDeriveSources, deriveBindingRefusal, type DeriveSourceNode } from '../deriveSources'
import { derivedCacheKey, setDerivedSourceCacheLimitsForTest } from '@/kernel/derivedSourceCache'

function deriveRow(id: string, source: string, label?: string) {
  return { id, kind: 'derive_part', ...(label ? { label } : {}), derive_part: { source } }
}

function doc(...sources: string[]) {
  return { features: sources.map((source, i) => deriveRow(`d${i}`, source)) }
}

function resolverOf(nodes: Record<string, DeriveSourceNode>): {
  node: (id: string) => Promise<DeriveSourceNode | null>
  key: (id: string) => Promise<string | undefined>
} {
  return {
    node: async id => nodes[id] ?? null,
    key: async id => nodes[id]?.spec ? `key-${id}` : undefined,
  }
}

describe('collectDeriveSources', () => {
  it('orders a derive chain children before parents', async () => {
    const sources = {
      B: { name: 'B', kind: 'part', trashed: false, spec: doc('C') },
      C: { name: 'C', kind: 'part', trashed: false, spec: doc() },
    }
    const closure = await collectDeriveSources(doc('B'), 'A', 'A', resolverOf(sources))
    expect(closure.sources.map(s => s.docId)).toEqual(['C', 'B'])
    expect(closure.sources.map(s => s.key)).toEqual(['key-C', 'key-B'])
  })

  it('names a missing direct source from its derive row label', async () => {
    const closure = await collectDeriveSources(
      { features: [deriveRow('d1', 'missing-id', 'Bracket')] }, 'A', 'A', resolverOf({}),
    )
    expect(closure.sources).toHaveLength(1)
    expect(closure.sources[0].error).toBe('the source part Bracket is not in this workspace')
    expect(closure.sources[0].key).toBeUndefined()
  })

  it('propagates a nested missing source up to the source the host reaches', async () => {
    const sources = {
      B: { name: 'B', kind: 'part', trashed: false, spec: { features: [deriveRow('d1', 'C', 'Cutter')] } },
    }
    const closure = await collectDeriveSources(doc('B'), 'A', 'A', resolverOf(sources))
    expect(closure.sources.map(s => s.docId)).toEqual(['C', 'B'])
    expect(closure.sources[1].error).toBe('the source part Cutter is not in this workspace')
    expect(closure.sources[1].key).toBeUndefined()
  })

  it('refuses a non-part source by named kind', async () => {
    const sources = {
      sub: { name: 'Gripper', kind: 'assembly', trashed: false, spec: doc() },
    }
    const closure = await collectDeriveSources(doc('sub'), 'A', 'A', resolverOf(sources))
    expect(closure.sources[0].error).toBe('Gripper is an assembly, not a part; a derive source must be a part document')
  })

  it('catches a cycle under a source and names its path', async () => {
    const sources = {
      B: { name: 'Bracket', kind: 'part', trashed: false, spec: doc('C') },
      C: { name: 'Plate', kind: 'part', trashed: false, spec: doc('B') },
    }
    const closure = await collectDeriveSources(doc('B'), 'A', 'A', resolverOf(sources))
    expect(closure.sources[1].error).toBe('circular derive: Bracket, Plate, Bracket')
    expect(closure.sources.every(s => s.key === undefined)).toBe(true)
  })

  it('refuses a host deriving itself', async () => {
    const closure = await collectDeriveSources(doc('A'), 'A', 'Housing', resolverOf({}))
    expect(closure.sources[0].error).toBe('circular derive: Housing, Housing')
  })

  it('stops past the depth cap', async () => {
    const nodes: Record<string, DeriveSourceNode> = {}
    for (let i = 0; i < 40; i++) {
      nodes[`n${i}`] = { name: `n${i}`, kind: 'part', trashed: false, spec: doc(`n${i + 1}`) }
    }
    const closure = await collectDeriveSources(doc('n1'), 'A', 'A', resolverOf(nodes))
    expect(closure.sources.some(s => s.error?.includes('deeper than 32'))).toBe(true)
  })
})

describe('deriveBindingRefusal', () => {
  it('refuses an unbound direct or nested source and lists the bound ids', () => {
    const bound = new Map([['B', doc()]])
    expect(deriveBindingRefusal(doc('B', 'C'), bound))
      .toContain('the part references unbound derive source(s): C; bound sources: B')
    expect(deriveBindingRefusal(doc('B'), new Map()))
      .toContain('bound sources: none')
    expect(deriveBindingRefusal(doc('B'), bound)).toBeNull()
  })

  it('refuses a cycle among bound sources with its path', () => {
    const bound = new Map([
      ['B', doc('C')],
      ['C', doc('B')],
    ])
    expect(deriveBindingRefusal(doc('B'), bound)).toBe('circular derive: B, C, B')
  })

  it('keeps the cache key fingerprint in the key namespace', () => {
    expect(derivedCacheKey('closure')).toContain('closure|')
    setDerivedSourceCacheLimitsForTest(null)
  })
})
