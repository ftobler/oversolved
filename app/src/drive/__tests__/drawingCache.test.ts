// @vitest-environment node
//
// The headless cache follows the editor cache's rules: 3 generations per
// source, recency refreshed on use, a byte budget with the source count only as
// a backstop, and the working set pinned. The OCCT pin is part of the key, so a
// missing pin must stop the run instead of becoming an empty key.

import { describe, expect, it } from 'vitest'
import { memoryProjectionCache, readOccPinTag } from '../headlessDrawing'
import { MAX_PROJECTION_SOURCES } from '@/drawing/projectionCache'

function entry(source: string, generation: string): {
  cacheKey: string
  source: string
  generation: string
  bytes: Uint8Array
  resolutions: []
} {
  return {
    cacheKey: `${source}|${generation}`,
    source,
    generation,
    bytes: Uint8Array.from([generation.length]),
    resolutions: [],
  }
}

describe('headless drawing cache and pin', () => {
  it('keeps at most 3 generations per source', async () => {
    const cache = memoryProjectionCache()
    for (const generation of ['g1', 'g2', 'g3', 'g4']) await cache.put(entry('one', generation))
    expect(cache.generationCount('one')).toBe(3)
    expect(await cache.get('one|g1')).toBeUndefined()
    expect(await cache.get('one|g4')).toBeDefined()
  })

  it('keeps at most the source count backstop', async () => {
    const cache = memoryProjectionCache()
    for (let index = 0; index <= MAX_PROJECTION_SOURCES; index++) {
      await cache.put(entry(`source-${index}`, 'g1'))
    }
    expect(cache.sourceCount()).toBe(MAX_PROJECTION_SOURCES)
    expect(await cache.get('source-0|g1')).toBeUndefined()
    expect(await cache.get(`source-${MAX_PROJECTION_SOURCES}|g1`)).toBeDefined()
  })

  it('refreshes recency on a hit and pins the working set', async () => {
    const cache = memoryProjectionCache()
    for (let index = 0; index < MAX_PROJECTION_SOURCES; index++) {
      await cache.put(entry(`source-${index}`, 'g1'))
    }
    await cache.get('source-0|g1')
    await cache.put(entry('source-new', 'g1'))
    expect(await cache.get('source-0|g1')).toBeDefined()
    expect(await cache.get('source-1|g1')).toBeUndefined()

    const pinned = memoryProjectionCache()
    for (let index = 0; index < MAX_PROJECTION_SOURCES; index++) {
      await pinned.put(entry(`source-${index}`, 'g1'))
    }
    await pinned.put(entry('source-new', 'g1'), { pinned: ['source-0'] })
    expect(await pinned.get('source-0|g1')).toBeDefined()
    expect(await pinned.get('source-1|g1')).toBeUndefined()
  })

  it('fails loudly when the pin file cannot be read', () => {
    expect(() => readOccPinTag(new URL('./missing-occ.pin.json', import.meta.url)))
      .toThrow(/OCCT pin/)
  })
})
