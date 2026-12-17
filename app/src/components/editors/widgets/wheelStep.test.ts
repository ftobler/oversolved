import { describe, it, expect } from 'vitest'
import { PLAIN_NUMBER, stepPlainNumber } from './wheelStep'

describe('PLAIN_NUMBER', () => {
  it('matches a signed integer or decimal', () => {
    expect(PLAIN_NUMBER.test('10')).toBe(true)
    expect(PLAIN_NUMBER.test('-3')).toBe(true)
    expect(PLAIN_NUMBER.test('2.5')).toBe(true)
  })
})

describe('stepPlainNumber', () => {
  it('steps an integer up by exactly one', () => {
    expect(stepPlainNumber('10', 1)).toBe(11)
  })

  it('steps an integer down by exactly one', () => {
    expect(stepPlainNumber('10', -1)).toBe(9)
  })

  it('steps by one regardless of magnitude', () => {
    expect(stepPlainNumber('1000000', 1)).toBe(1000001)
    expect(stepPlainNumber('1', 1)).toBe(2)
  })

  it('steps a decimal by one, keeping its fraction', () => {
    expect(stepPlainNumber('2.5', 1)).toBe(3.5)
    expect(stepPlainNumber('2.5', -1)).toBe(1.5)
  })

  it('steps a negative through zero', () => {
    expect(stepPlainNumber('-1', 1)).toBe(0)
    expect(Object.is(stepPlainNumber('-1', 1), 0)).toBe(true)
    expect(stepPlainNumber('0', -1)).toBe(-1)
  })

  it('keeps the text decimals without binary float noise', () => {
    const up = stepPlainNumber('6.3', 1)
    expect(up).toBe(7.3)
    expect(String(up)).toBe('7.3')
    expect(stepPlainNumber('7.3', -1)).toBe(6.3)
    expect(stepPlainNumber('0.1', 1)).toBe(1.1)
    expect(stepPlainNumber('0.25', -1)).toBe(-0.75)
    expect(stepPlainNumber('-0.5', 1)).toBe(0.5)
    expect(Object.is(stepPlainNumber('1', -1), 0)).toBe(true)
    expect(stepPlainNumber('12.000', 1)).toBe(13)
  })

  it('handles more fraction digits than toFixed accepts without throwing', () => {
    expect(stepPlainNumber('1.' + '0'.repeat(120), 1)).toBe(2)
  })

  it('never adds fraction digits across decimal sweeps', () => {
    const fractionDigits = (s: string) => s.includes('.') ? s.split('.')[1].length : 0
    for (const decimals of [1, 2, 3]) {
      const scale = 10 ** decimals
      for (let i = -5 * scale; i <= 5 * scale; i++) {
        const text = (i / scale).toFixed(decimals)
        const start = fractionDigits(text)
        for (const dir of [1, -1] as const) {
          const next = stepPlainNumber(text, dir)
          expect(next).not.toBeNull()
          expect(fractionDigits(String(next))).toBeLessThanOrEqual(start)
        }
      }
    }
  })

  it('refuses an empty or blank box', () => {
    expect(stepPlainNumber('', 1)).toBeNull()
    expect(stepPlainNumber('   ', 1)).toBeNull()
  })

  it('refuses an expression', () => {
    expect(stepPlainNumber('width*2', 1)).toBeNull()
    expect(stepPlainNumber('50+25', 1)).toBeNull()
  })

  it('refuses a half-typed number', () => {
    expect(stepPlainNumber('1.', 1)).toBeNull()
    expect(stepPlainNumber('.5', 1)).toBeNull()
    expect(stepPlainNumber('-', 1)).toBeNull()
  })
})
