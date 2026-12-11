// @vitest-environment node
// The shared id-source golden. The Rust IdSource is a byte-exact port of
// makePrng and seededIdSource; this file writes the reference streams and the
// doc-core cargo test reads the same fixture, so neither language can move
// without the other failing.
//
// Regenerate after a deliberate generator change:
//   UPDATE_GENERATED=1 npx vitest run src/drive/__tests__/idsGolden.test.ts
import { describe, it, expect } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makePrng } from '@/utils/core/prng'
import {
  DRIVE_ID_SEED,
  driveSeedFor,
  seededIdSource,
  stepSeedFor,
} from '@/drive/seededIds'

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../doc-core/tests/fixtures/ids_golden.json',
)

const DOC_HASH = 'a'.repeat(64)
const STEP = {
  mutation: { type: 'add_rect', featureId: 'sk1', x: 10, y: 20 },
  continueOnError: true,
}
const STEP_WITHOUT_FLAG = { mutation: { type: 'add_rect', featureId: 'sk1', x: 10, y: 20 } }

function prngGolden(seed: number) {
  const next = makePrng(seed)
  return { seed, draws: Array.from({ length: 1000 }, () => next()) }
}

function minted(seed: number, bytes: number, count: number) {
  const source = seededIdSource(seed)
  return Array.from({ length: count }, () => {
    const id = source(bytes)
    return { id, index: source.index() }
  })
}

const seekSource = seededIdSource(DRIVE_ID_SEED)
seekSource.seek(123)
const seekId = seekSource(12)

const stepSeed = stepSeedFor(DOC_HASH, STEP)

const FIXTURE_VALUE = {
  drive_seed: DRIVE_ID_SEED,
  prng: [0, 1, 990, DRIVE_ID_SEED].map(prngGolden),
  ids: {
    seed: DRIVE_ID_SEED,
    bytes: 12,
    minted: minted(DRIVE_ID_SEED, 12, 50),
  },
  // 12 bytes is a whole number of base64 groups; 7 and 8 exercise the final
  // one- and two-byte chunks the mint's encoder shares with btoa.
  lengths: [7, 8].map(bytes => ({
    seed: DRIVE_ID_SEED,
    bytes,
    minted: minted(DRIVE_ID_SEED, bytes, 3),
  })),
  seek: {
    seed: DRIVE_ID_SEED,
    bytes: 12,
    target: 123,
    minted: { id: seekId, index: seekSource.index() },
  },
  step: {
    doc_hash: DOC_HASH,
    step: STEP,
    step_without_flag: STEP_WITHOUT_FLAG,
    drive_seed: driveSeedFor(DOC_HASH),
    seed: stepSeed,
    bytes: 12,
    minted: minted(stepSeed, 12, 5),
  },
}

describe('the shared id-source golden', () => {
  it('ignores the runner control flag when seeding a step', () => {
    expect(stepSeedFor(DOC_HASH, STEP_WITHOUT_FLAG)).toBe(stepSeed)
  })

  it('matches the checked-in golden', () => {
    if (process.env.UPDATE_GENERATED === '1') {
      mkdirSync(path.dirname(FIXTURE), { recursive: true })
      writeFileSync(FIXTURE, `${JSON.stringify(FIXTURE_VALUE, null, 1)}\n`)
      return
    }
    expect(existsSync(FIXTURE), `missing ${FIXTURE}`).toBe(true)
    expect(JSON.parse(readFileSync(FIXTURE, 'utf8'))).toEqual(FIXTURE_VALUE)
  })
})
