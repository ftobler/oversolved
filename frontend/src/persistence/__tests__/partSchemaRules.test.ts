// The cross-field rules the served part schema carries on top of the Rust
// type: a projection constraint must name the pick it holds. The type cannot
// express the condition, so the generator patches it and this test reads the
// served contract with a real draft-07 validator.
import { describe, it, expect } from 'vitest'
import Ajv from 'ajv'
import { PART_DOC_SCHEMA } from '../partDocSchema'

const validate = new Ajv({ allErrors: true }).compile(PART_DOC_SCHEMA)

function sketchWith(constraint: Record<string, unknown>): Record<string, unknown> {
  return {
    version: 10,
    kind: 'part',
    features: [{ id: 'sk1', kind: 'sketch', constraints: [constraint] }],
  }
}

describe('part document cross-field rules', () => {
  it('refuses a projection constraint with no source', () => {
    expect(validate(sketchWith({ id: 'c1', kind: 'projection', target: '$l1' }))).toBe(false)
  })

  it('accepts a projection constraint that names its source', () => {
    expect(validate(sketchWith({
      id: 'c1', kind: 'projection', target: '$l1', source: '?@ex1:flatface',
    }))).toBe(true)
  })
})
