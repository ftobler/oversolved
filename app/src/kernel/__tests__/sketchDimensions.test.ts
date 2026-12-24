// The one place a sketch's dimension texts become numbers. Every case here is
// pure: no solver, no document hook.
import { describe, it, expect } from 'vitest'
import { draftDimension, resolveSketchDimensions } from '../sketchDimensions'
import { namedDimensionValuesOf, variableScopeAt } from '../features/variable'
import type { PartFeature } from '@/types/cad'

const row = (name: string | undefined, value: number | string, extra: object = {}) =>
  ({ id: `id_${name ?? 'row'}`, kind: 'length', value, ...(name !== undefined && { name }), ...extra })

describe('resolveSketchDimensions', () => {
  it('reads a driving name before and after its definition', () => {
    const { values, reasons, own } = resolveSketchDimensions([
      row(undefined, 'a + 1'), row('a', 10), row(undefined, 'a * 2'),
    ])
    expect(values).toEqual([11, 10, 20])
    expect(reasons).toEqual([undefined, undefined, undefined])
    expect(own).toEqual({ a: 10 })
  })

  it('follows a chain and mixes in an outer variable', () => {
    const { values, own } = resolveSketchDimensions(
      [row('c', 'b + 1'), row('b', 'a * width'), row('a', 5)], { width: 3 },
    )
    expect(values).toEqual([16, 15, 5])
    expect(own).toEqual({ a: 5, b: 15, c: 16 })
  })

  it('drops every row of a loop, names a user of it, and keeps the rest', () => {
    const { values, reasons, own } = resolveSketchDimensions([
      row('a', 'b + 1'), row('b', 'a * 2'), row(undefined, 'a'), row('d', 4), row(undefined, 'd / 2'),
    ])
    expect(values).toEqual([undefined, undefined, undefined, 4, 2])
    expect(reasons).toEqual([
      '"a" depends on itself: a, b, a',
      '"b" depends on itself: b, a, b',
      '"a" has no value; correct that dimension first',
      undefined,
      undefined,
    ])
    expect(own).toEqual({ d: 4 })
    expect(resolveSketchDimensions([row('a', 'a * 2')]).reasons)
      .toEqual(['"a" depends on itself: a, a'])
  })

  it('refuses a driven name and keeps driven rows out of every loop', () => {
    const { values, reasons, own } = resolveSketchDimensions([
      row('slot_len', 'a', { driven: true }), row('a', 'slot_len + 1'),
    ])
    expect(values[1]).toBeUndefined()
    expect(reasons[1]).toBe('"slot_len" is a driven dimension; its value is only known after this sketch is solved')
    expect(own).toEqual({})
  })

  it('reads a name mathjs would take for a unit or a constant', () => {
    expect(resolveSketchDimensions([row('mm', 5), row(undefined, 'mm * 2')]).values).toEqual([5, 10])
    expect(resolveSketchDimensions([row('tau', 1, { driven: true }), row(undefined, 'tau * 2')]).reasons[1])
      .toContain('"tau" is a driven dimension')
  })

  it('lets an outer name win over an own name', () => {
    const { values, own } = resolveSketchDimensions([row('a', 5), row(undefined, 'a')], { a: 7 })
    expect(values).toEqual([5, 7])
    expect(own).toEqual({})
  })

  it('leaves a function call and a non-dimension row out of the names', () => {
    const { values, reasons } = resolveSketchDimensions([
      row('sqrt', 3), row(undefined, 'sqrt(16)'), row('level', 2, { kind: 'horizontal' }), row(undefined, 'level'),
    ])
    expect(values[1]).toBe(4)
    expect(reasons[3]).toBe('unknown name "level"; defined in this sketch: sqrt')
  })

  it('lists the names above and in this sketch for an unknown one', () => {
    expect(resolveSketchDimensions([row('a', 5), row(undefined, 'a + foo')], { width: 3 }).reasons[1])
      .toBe('unknown name "foo"; defined above this feature: width; in this sketch: a')
  })

  it('publishes the same numbers inside the sketch and to later features', () => {
    // Two parallel lines draw an angle as a distance, so the drawn number is
    // not the angle the row states.
    const kinds = [
      'length', 'radius', 'diameter', 'point_distance', 'point_distance_x',
      'point_distance_y', 'line_distance', 'radius_difference',
    ]
    const constraints = [
      ...kinds.map((kind, i) => ({ id: `d${i}`, kind, name: `n${i}`, value: i + 1 })),
      { id: 'w', kind: 'angle', name: 'wedge', value: 'n0 * 40', supplement: true },
      { id: 'p', kind: 'angle', name: 'flat', value: 180 },
    ]
    const sketch = { id: 'sk1', kind: 'sketch', constraints } as unknown as PartFeature
    const { own } = resolveSketchDimensions(constraints)
    expect(own).toMatchObject({ n0: 1, wedge: 40, flat: 180 })
    expect(variableScopeAt([sketch], 1)).toEqual(own)
    const solved = Object.fromEntries([
      ...kinds.map((_, i) => [`d${i}`, { residual: 0, render: { kind: 'dim_linear', value: i + 1 } }]),
      ['w', { residual: 0, render: { kind: 'dim_angle', value: 140, supplement: true } }],
      ['p', { residual: 0, render: { kind: 'dim_linear', value: 6.5 } }],
    ])
    expect(namedDimensionValuesOf(sketch, { constraints: solved })).toEqual(own)
  })
})

describe('draftDimension', () => {
  const rows = [row('a', 10), row('b', 'a * 2'), row('m', 1, { driven: true })]

  it('judges a new text for one row against the others', () => {
    expect(draftDimension(rows, { id: 'id_a', value: '7 + 1' })).toEqual({ value: 8, reason: null })
    expect(draftDimension(rows, { id: 'id_b', value: 'a / 4' })).toEqual({ value: 2.5, reason: null })
    expect(draftDimension(rows, { id: 'id_a', value: 'b' }).reason).toBe('"a" depends on itself: a, b, a')
    expect(draftDimension(rows, { id: 'id_a', value: 'm' }).reason).toContain('is a driven dimension')
  })

  it('judges a row that is not in the sketch yet by its name', () => {
    expect(draftDimension(rows, { kind: 'length', value: 'b + 1' })).toEqual({ value: 21, reason: null })
    expect(draftDimension(rows, { kind: 'length', name: 'c', value: 'c' }).reason)
      .toBe('"c" depends on itself: c, c')
  })
})
