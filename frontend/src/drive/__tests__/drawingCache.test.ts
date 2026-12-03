// @vitest-environment node
//
// The headless cache follows the editor cache's bounds: 3 generations per
// source and 32 sources, least recently used first out. The OCCT pin is part of
// the key, so a missing pin must stop the run instead of becoming an empty key.

import { describe, expect, it } from 'vitest'
import { memoryProjectionCache, readOccPinTag } from '../headlessDrawing'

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

  it('keeps at most 32 sources', async () => {
    const cache = memoryProjectionCache()
    for (let index = 0; index < 33; index++) await cache.put(entry(`source-${index}`, 'g1'))
    expect(cache.sourceCount()).toBe(32)
    expect(await cache.get('source-0|g1')).toBeUndefined()
    expect(await cache.get('source-32|g1')).toBeDefined()
  })

  it('fails loudly when the pin file cannot be read', () => {
    expect(() => readOccPinTag(new URL('./missing-occ.pin.json', import.meta.url)))
      .toThrow(/OCCT pin/)
  })
})
