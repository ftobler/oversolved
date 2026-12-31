import { describe, it, expect } from 'vitest'
import { defaultDocName } from '@/workspace/defaultDocName'

describe('defaultDocName', () => {
  it('gives the first number for each kind when no names exist', () => {
    expect(defaultDocName('part', [])).toBe('part 1')
    expect(defaultDocName('assembly', [])).toBe('assembly 1')
    expect(defaultDocName('drawing', [])).toBe('drawing 1')
  })

  it('increments past taken numbers', () => {
    expect(defaultDocName('part', ['part 1'])).toBe('part 2')
    expect(defaultDocName('part', ['part 1', 'part 2'])).toBe('part 3')
  })

  it('fills a gap instead of taking max-plus-one', () => {
    expect(defaultDocName('part', ['part 1', 'part 3'])).toBe('part 2')
    expect(defaultDocName('part', ['part 2'])).toBe('part 1')
  })

  it('blocks only the candidate string itself, for every kind', () => {
    expect(defaultDocName('part', ['assembly 1', 'drawing 1'])).toBe('part 1')
    expect(defaultDocName('assembly', ['part 1', 'drawing 1'])).toBe('assembly 1')
    expect(defaultDocName('drawing', ['part 1', 'assembly 1'])).toBe('drawing 1')
  })

  it('ignores unrelated names', () => {
    expect(defaultDocName('part', ['Bracket', 'Gearbox', 'shaft.step'])).toBe('part 1')
  })

  it('matches case-insensitively and after trimming', () => {
    expect(defaultDocName('part', ['Part 1'])).toBe('part 2')
    expect(defaultDocName('assembly', ['ASSEMBLY 1'])).toBe('assembly 2')
    expect(defaultDocName('drawing', [' drawing 1 '])).toBe('drawing 2')
    expect(defaultDocName('part', ['Part 1', 'ASSEMBLY 1', ' drawing 1 '])).toBe('part 2')
  })

  it('does not block on non-exact lookalikes', () => {
    expect(defaultDocName('part', ['part 01', 'part1', 'part 1 copy'])).toBe('part 1')
  })

  it('accepts an array and a Set of names', () => {
    expect(defaultDocName('part', ['part 1'])).toBe('part 2')
    expect(defaultDocName('part', new Set(['part 1']))).toBe('part 2')
    expect(defaultDocName('assembly', new Set(['assembly 1', 'assembly 2']))).toBe('assembly 3')
  })
})
