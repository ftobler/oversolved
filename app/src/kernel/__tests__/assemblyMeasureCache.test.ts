import { describe, expect, it } from 'vitest'
import { AssemblyMeasureBuildCache, type CachedAssemblyBuild, type CachedMeasureSolid } from '@/kernel/assemblyMeasureCache'
import { HandleTable } from '@/kernel/occ/handleTable'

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

  it('disposes handles on an ordinary clear', () => {
    const cache = new AssemblyMeasureBuildCache()
    let deleted = 0
    cache.getOrBuild('a', () => fakeBuild(() => { deleted++ }))
    cache.clear()
    expect(cache.size).toBe(0)
    expect(deleted).toBe(1)
  })
})
