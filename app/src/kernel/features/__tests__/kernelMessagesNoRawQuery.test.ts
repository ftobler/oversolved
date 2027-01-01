// A refusal names a pick; it never prints the pick's raw query. This guards the
// kernel leaves that used to interpolate one into their sentence: the bug was a
// quoted `?...;@...` string in front of the user. Each site now goes through
// pickPhrase/pickName, so the query variable must not appear in a template at
// all. A source scan is the cheap catch-all the plan asks for.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const FEATURES = join(__dirname, '..')
const FILES = [
  'postRegister.ts',
  'linearPattern.ts',
  'circularPattern.ts',
  'curvePattern.ts',
  'transformMirror.ts',
  'shared/directionStep.ts',
  'shared/pickTarget.ts',
  'instancePattern.ts',
  'wrap.ts',
  'extrude.ts',
]

// The query variables those leaves used to print.
const RAW_QUERY_TEMPLATE = /\$\{(?:query|ref|axisQuery|targetRef|upToRef|trFrom|trTo|scaleCenterQuery|partQuery)\}/

describe('kernel refusal messages', () => {
  for (const file of FILES) {
    it(`${file} does not interpolate a raw pick query`, () => {
      const source = readFileSync(join(FEATURES, file), 'utf8')
      expect(source).not.toMatch(RAW_QUERY_TEMPLATE)
      expect(source).not.toMatch(/query '\$\{/)
      expect(source).not.toMatch(/target '\$\{/)
    })
  }
})
