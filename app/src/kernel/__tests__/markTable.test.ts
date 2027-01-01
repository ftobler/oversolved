import { describe, expect, it } from 'vitest'
import { knurlRidgeCount, knurlSpecOf, knurlText, markText } from '../markTable'

describe('knurl mark text', () => {
  it('names each pattern after DIN 82 and uses a name when given', () => {
    expect(knurlText({ pattern: 'straight', pitch: 0.8 })).toBe('DIN 82 RAA 0.8')
    expect(knurlText({ pattern: 'diagonal_left', pitch: 0.6 })).toBe('DIN 82 RBL 0.6')
    expect(knurlText({ pattern: 'diagonal_right', pitch: 1 })).toBe('DIN 82 RBR 1')
    expect(knurlText({ pattern: 'diamond', pitch: 1.6 })).toBe('DIN 82 RGE 1.6')
    expect(knurlText({ pattern: 'diamond', pitch: 0.8, name: 'Rolled 16' })).toBe('Rolled 16')
    expect(markText({ type: 'knurl', pattern: 'diamond', pitch: 0.8 })).toBe('DIN 82 RGE 0.8')
    expect(markText({ type: 'thread', nominal: 6, pitch: 1 })).toBe('M6x1')
  })

  it('accepts a valid knurl spec and refuses a zero pitch or unknown pattern', () => {
    expect(knurlSpecOf({ type: 'knurl', pattern: 'diamond', pitch: 0.8 }))
      .toEqual({ pattern: 'diamond', pitch: 0.8 })
    expect(knurlSpecOf({ type: 'knurl', pattern: 'diamond', pitch: 0 })).toBeNull()
    expect(knurlSpecOf({ type: 'knurl', pattern: 'bogus', pitch: 0.8 })).toBeNull()
    expect(knurlSpecOf({ type: 'thread', nominal: 6, pitch: 1 })).toBeNull()
  })

  it('rounds the ridge count around the circumference to a whole number', () => {
    for (const radius of [1, 2.5, 3.1, 4.7, 5]) {
      for (const pitch of [0.5, 0.8, 1.6]) {
        const count = knurlRidgeCount(radius, pitch)
        expect(Number.isInteger(count)).toBe(true)
        expect(count).toBe(Math.max(1, Math.round((2 * Math.PI * radius) / pitch)))
      }
    }
  })
})
