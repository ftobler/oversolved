// @vitest-environment node
// The shared stableJson/docHash golden. Each case carries its own JSON text so
// values JSON.stringify would rewrite (notably -0) reach the parser unchanged.
// doc-core's cargo test reads the same file and must produce the same text and
// SHA-256 for every case.
//
// Regenerate after a deliberate serializer change:
//   UPDATE_GENERATED=1 npx vitest run src/drive/__tests__/stableJsonFixture.test.ts
import { describe, it, expect } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stableJson } from '@/kernel/builderHash'
import { docHashOf } from '@/drive/docHash'

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../doc-core/tests/fixtures/stable_json.json',
)

// Every entry is the JSON text of the input, not the value: that keeps -0 and
// a key inserted in a non-sorted order observable.
const INPUTS = [
  '0',
  '-0',
  '-0.0',
  '1',
  '5',
  '-5',
  '0.1',
  '0.30000000000000004',
  '1e-7',
  '1e-6',
  '1e-5',
  '1e20',
  '1e21',
  '1.5e21',
  '123456789012345680000',
  '1.7976931348623157e308',
  '5e-324',
  '3.141592653589793',
  '100',
  '1.2345678901234567',
  '9007199254740992',
  '9007199254740993',
  '18446744073709551615',
  // Exactly halfway between two shortest decimals: JavaScript takes the even
  // last digit where Rust's formatter rounds away from zero.
  '2140515060585607.2',
  '-2140515060585607.2',
  '-278047015010762.12',
  '""',
  '"plain"',
  '"quote\\"here"',
  '"back\\\\slash"',
  '"ctrl\\u0000\\u0001\\b\\t\\n\\f\\r"',
  '"unicode é"',
  '"non-BMP 😀"',
  '[]',
  '[1,2,3]',
  '[null,true,false]',
  '[[1],[2,[3]]]',
  '{}',
  '{"b":1,"a":2}',
  '{"a":{"z":1,"y":[2,3]},"b":null}',
  '{"\\uE000":1,"\\uD800\\uDC00":2}',
  '{"\\uD800\\uDC00":2,"\\uE000":1}',
  '{"a\\"b":1,"c\\\\d":2}',
  '{"tab\\t":1}',
  '{"a":1,"A":2,"aa":3,"aA":4}',
  '{"10":1,"9":2,"a":3,"-1":4,"01":5,"4294967294":6,"4294967295":7}',
  '[{"b":2,"a":1},{"d":4,"c":3}]',
  '"\\u2028\\u2029"',
]

const VALUES = INPUTS.map((json) => {
  const value = JSON.parse(json)
  return { json, stable: stableJson(value), hash: docHashOf(value) }
})

describe('the shared stableJson golden', () => {
  it('covers the number, unicode and escape spellings the plan names', () => {
    const texts = VALUES.map(value => value.json)
    for (const required of ['0.1', '1e21', '1e-7', '-0', '5', '123456789012345680000']) {
      expect(texts).toContain(required)
    }
    expect(VALUES.length).toBeGreaterThanOrEqual(40)
  })

  it('matches the checked-in golden', () => {
    if (process.env.UPDATE_GENERATED === '1') {
      mkdirSync(path.dirname(FIXTURE), { recursive: true })
      writeFileSync(FIXTURE, `${JSON.stringify({ values: VALUES }, null, 1)}\n`)
      return
    }
    expect(existsSync(FIXTURE), `missing ${FIXTURE}`).toBe(true)
    expect(JSON.parse(readFileSync(FIXTURE, 'utf8'))).toEqual({ values: VALUES })
  })
})
