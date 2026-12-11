// @vitest-environment node
//
// The real action-matrix sweep's shard split, checked without a kernel: every
// document replays in exactly one shard, and every shard index the recipe can
// name has a file that registers it. A missing or mis-numbered shard file would
// drop its slice of documents while the sweep still reported green.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { SHARD_FILES, shardCount, shardSeeds } from './actionMatrixShards'

const DIR = join(process.cwd(), 'src/testing/actionMatrix')

function shardFileName(shard: number): string {
  return shard === 0 ? 'actionMatrixReal.test.ts' : `actionMatrixShard${shard}Real.test.ts`
}

describe('the real action-matrix shard split', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('replays every document in exactly one shard for every shard count', () => {
    for (const total of [0, 1, 4, 7, 59]) {
      for (let count = 1; count <= SHARD_FILES; count++) {
        const all = Array.from({ length: count }, (_, shard) => shardSeeds(total, shard, count)).flat()
        expect(all.sort((a, b) => a - b), `${total} documents over ${count} shards`).toEqual(
          Array.from({ length: total }, (_, i) => i),
        )
      }
    }
  })

  it('balances the slices to within one document', () => {
    const sizes = [0, 1, 2, 3].map(shard => shardSeeds(60, shard, 4).length)
    expect(sizes).toEqual([15, 15, 15, 15])
  })

  it('defaults to one shard and refuses more shards than files', () => {
    vi.stubEnv('ACTION_MATRIX_SHARDS', '')
    vi.stubEnv('MATRIX_SHARDS', '')
    expect(shardCount()).toBe(1)
    vi.stubEnv('ACTION_MATRIX_SHARDS', String(SHARD_FILES))
    expect(shardCount()).toBe(SHARD_FILES)
    vi.stubEnv('ACTION_MATRIX_SHARDS', String(SHARD_FILES + 1))
    expect(() => shardCount()).toThrow(new RegExp(`exceeds the ${SHARD_FILES} shard files`))
  })

  it('has one file per shard index, each registering its own index', () => {
    for (let shard = 0; shard < SHARD_FILES; shard++) {
      const text = readFileSync(join(DIR, shardFileName(shard)), 'utf8')
      expect(text, shardFileName(shard)).toContain(`await describeRealActionMatrixShard(${shard})`)
    }
  })

  it('lists every shard file in the action-matrix recipe and caps at the roster', () => {
    // The recipe names its files explicitly, so a shard file it forgets would
    // never run and its slice of documents would vanish from a green sweep.
    const justfile = readFileSync(join(process.cwd(), '..', 'justfile'), 'utf8')
    const recipe = /^action-matrix:\n((?: {4}.*\n)+)/m.exec(justfile)
    expect(recipe, 'action-matrix recipe not found in the justfile').not.toBeNull()
    for (let shard = 0; shard < SHARD_FILES; shard++) {
      expect(recipe![1], shardFileName(shard)).toContain(`src/testing/actionMatrix/${shardFileName(shard)}`)
    }
    // The shell cap and the roster must name the same maximum; drift either way
    // silently strands files or fails the sweep above the files on disk.
    const cap = /shard_count "[^"]*" (\d+)/.exec(recipe![1])
    expect(cap, 'action-matrix does not size its shards with shard_count').not.toBeNull()
    expect(Number(cap![1])).toBe(SHARD_FILES)
  })

  it('has no shard file beyond SHARD_FILES', () => {
    const extra = readdirSync(DIR).filter(name => {
      const match = /^actionMatrixShard(\d+)Real\.test\.ts$/.exec(name)
      return match !== null && Number(match[1]) >= SHARD_FILES
    })
    expect(extra).toEqual([])
  })
})
