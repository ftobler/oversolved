// The expression fixture shared with the loader. `part-core/tests/fixtures/
// eval_expr.json` was generated from mathjs through this module; the Rust
// `load::eval` parser reads the same file, so a count or thickness string the
// loader judges and the editor evaluates cannot drift.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { evalExpr } from '../evalExpr'

interface Fixture {
  cases: Array<{ expr: string; value: number | null }>
}

const fixture = JSON.parse(
  readFileSync(join(__dirname, '../../../../part-core/tests/fixtures/eval_expr.json'), 'utf8'),
) as Fixture

describe('the loader expression fixture', () => {
  it('matches every stored mathjs result', () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(30)
    for (const { expr, value } of fixture.cases) {
      const actual = evalExpr(expr)
      if (value === null) expect(Number.isNaN(actual), expr).toBe(true)
      else expect(actual, expr).toBeCloseTo(value, 9)
    }
  })
})
