// The measure `flat` argument parser: the schema is only a hint to the client,
// so the server-side reader must refuse the same shapes the tests pin.

import { describe, expect, it } from 'vitest'
import { parseMeasureArgs } from '../mcpServer'

const doc = { id: 'flat-args', features: [] }

describe('measure flat arguments', () => {
  it('requires a face', () => {
    expect(() => parseMeasureArgs({ doc, flat: {} })).toThrow(/flat\.face/)
  })

  it('accepts a positive K and thickness and an outline boolean', () => {
    const args = parseMeasureArgs({ doc, flat: { face: '@body_ex1/face/2', k: 0.5, thickness: 2, outline: true } })
    expect(args.flat).toEqual({ face: '@body_ex1/face/2', k: 0.5, thickness: 2, outline: true })
  })

  it('refuses a non-positive K', () => {
    expect(() => parseMeasureArgs({ doc, flat: { face: 'x', k: 0 } })).toThrow(/flat\.k/)
    expect(() => parseMeasureArgs({ doc, flat: { face: 'x', k: -1 } })).toThrow(/flat\.k/)
  })

  it('refuses flat together with between', () => {
    expect(() => parseMeasureArgs({ doc, flat: { face: 'x' }, between: ['@body_ex1/face/0'] })).toThrow(/cannot be combined/)
  })

  it('refuses a non-boolean outline', () => {
    expect(() => parseMeasureArgs({ doc, flat: { face: 'x', outline: 'yes' } })).toThrow(/outline/)
  })
})
