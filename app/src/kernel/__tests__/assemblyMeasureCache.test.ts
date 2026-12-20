import { describe, expect, it } from 'vitest'
import { AssemblyMeasureBuildCache, liveMeasureSolids, type CachedAssemblyBuild, type CachedMeasureSolid } from '@/kernel/assemblyMeasureCache'
import { HandleTable } from '@/kernel/occ/handleTable'
import type { PartSolid } from '@/kernel/types3d'

function fakeBuild(onDelete: () => void): CachedAssemblyBuild {
  let deleted = false
  const obj = {
    delete() { deleted = true; onDelete() },
    isDeleted() { return deleted },
  }
  const table = new HandleTable()
  table.register(obj)
  const solids: CachedMeasureSolid[] = []
  return { table, solids }
}

describe('AssemblyMeasureBuildCache', () => {
  it('builds once per key and rebuilds when the key changes', () => {
    const cache = new AssemblyMeasureBuildCache()
    let builds = 0
    const build = () => {
      builds++
      return fakeBuild(() => {})
    }
    const first = cache.getOrBuild('a', build)
    const second = cache.getOrBuild('a', build)
    expect(second).toBe(first)
    expect(builds).toBe(1)
    expect(cache.getOrBuild('b', build)).not.toBe(first)
    expect(builds).toBe(2)
  })

  it('evicts the least recently used entry and disposes its handles', () => {
    const cache = new AssemblyMeasureBuildCache(2)
    const deleted: string[] = []
    cache.getOrBuild('a', () => fakeBuild(() => deleted.push('a')))
    cache.getOrBuild('b', () => fakeBuild(() => deleted.push('b')))
    // Touch a so b is the oldest.
    cache.get('a')
    cache.getOrBuild('c', () => fakeBuild(() => deleted.push('c')))
    expect(cache.size).toBe(2)
    expect(deleted).toEqual(['b'])
    expect(cache.get('a')).toBeDefined()
    expect(cache.get('b')).toBeUndefined()
    expect(cache.get('c')).toBeDefined()
  })

  it('drops handles on a trap clear without deleting them on the dead heap', () => {
    const cache = new AssemblyMeasureBuildCache()
    let deleted = 0
    cache.getOrBuild('a', () => fakeBuild(() => { deleted++ }))
    cache.clear(false)
    expect(cache.size).toBe(0)
    expect(deleted).toBe(0)
    expect(cache.get('a')).toBeUndefined()
  })

  it('keeps pinned entries alive across a request and trims after it', () => {
    const cache = new AssemblyMeasureBuildCache(2)
    const deleted: string[] = []
    const pinned = new Set(['a', 'b', 'c'])
    cache.getOrBuild('a', () => fakeBuild(() => deleted.push('a')), pinned)
    cache.getOrBuild('b', () => fakeBuild(() => deleted.push('b')), pinned)
    cache.getOrBuild('c', () => fakeBuild(() => deleted.push('c')), pinned)
    // Over capacity while all three are in use: none may be disposed mid-request.
    expect(cache.size).toBe(3)
    expect(deleted).toEqual([])
    expect(cache.get('a')).toBeDefined()
    expect(cache.get('b')).toBeDefined()
    expect(cache.get('c')).toBeDefined()
    cache.trim()
    expect(cache.size).toBe(2)
    expect(deleted).toEqual(['a'])
    expect(cache.get('b')).toBeDefined()
    expect(cache.get('c')).toBeDefined()
  })

  it('disposes handles on an ordinary clear', () => {
    const cache = new AssemblyMeasureBuildCache()
    let deleted = 0
    cache.getOrBuild('a', () => fakeBuild(() => { deleted++ }))
    cache.clear()
    expect(cache.size).toBe(0)
    expect(deleted).toBe(1)
  })
})

describe('liveMeasureSolids', () => {
  it('skips a body-less entry so the remaining indices match the rendered bodies', () => {
    const solid = (tx: number) => ({
      id: 'part',
      created_by: 'f1',
      modified_by: [],
      shape: { x: tx },
      sketch_id: '',
      brep_diff: null,
      profile_queries: [],
    }) as unknown as PartSolid
    const store = {
      body_0: { ...solid(0), shape: null } as unknown as PartSolid,
      body_1: solid(1),
      body_2: solid(2),
    }
    const solids = liveMeasureSolids(store)
    expect(solids.map(entry => entry.partId)).toEqual(['body_1', 'body_2'])
    expect(solids.map(entry => entry.solid.shape)).toEqual([store.body_1.shape, store.body_2.shape])
  })
})
