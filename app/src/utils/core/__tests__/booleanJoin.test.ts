// The under-picked boolean message: what the user must still pick, in the
// words of the editor, per operation. All three operations show Target and
// Tools, so none of these may quote a stored key.

import { describe, it, expect } from 'vitest'
import { booleanHasNoPicks, booleanPickProblem } from '@/utils/core/booleanJoin'

describe('booleanPickProblem', () => {
  it('union without a target names the target part', () => {
    expect(booleanPickProblem('union', '', ['@body_b']))
      .toBe('boolean: pick the target part to join')
  })

  it('union without a tool asks for at least one tool part to join', () => {
    expect(booleanPickProblem('union', '@body_a', []))
      .toBe('boolean: pick at least one tool part to join')
  })

  it('subtract without a target names the part to subtract from', () => {
    expect(booleanPickProblem('subtract', '', ['@body_b']))
      .toBe('boolean: pick the target part to subtract from')
  })

  it('subtract without a tool asks for at least one tool part', () => {
    expect(booleanPickProblem('subtract', '@body_a', []))
      .toBe('boolean: pick at least one tool part to subtract')
  })

  it('intersect without a target names the part to intersect', () => {
    expect(booleanPickProblem('intersect', '', ['@body_b']))
      .toBe('boolean: pick the target part to intersect')
  })

  it('intersect without a tool asks for at least one tool part', () => {
    expect(booleanPickProblem('intersect', '@body_a', []))
      .toBe('boolean: pick at least one tool part to intersect with')
  })

  it('treats an absent operation as the stored default, union', () => {
    expect(booleanPickProblem(undefined, '', [])).toBe('boolean: pick the target part to join')
    expect(booleanPickProblem(undefined, '@body_a', [])).toBe('boolean: pick at least one tool part to join')
  })

  it('returns null once the picks are complete for every operation', () => {
    expect(booleanPickProblem('union', '@body_a', ['@body_b'])).toBeNull()
    expect(booleanPickProblem('subtract', '@body_a', ['@body_b'])).toBeNull()
    expect(booleanPickProblem('intersect', '@body_a', ['@body_b'])).toBeNull()
  })
})

describe('booleanHasNoPicks', () => {
  it('is true only when both the target and the tool list hold nothing', () => {
    expect(booleanHasNoPicks('', [])).toBe(true)
    expect(booleanHasNoPicks('', ['', null as unknown as string])).toBe(true)
    expect(booleanHasNoPicks('@body_a', [])).toBe(false)
    expect(booleanHasNoPicks('', ['@body_b'])).toBe(false)
    expect(booleanHasNoPicks('@body_a', ['@body_b'])).toBe(false)
  })
})
