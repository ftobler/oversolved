import { describe, it, expect } from 'vitest'
import { rangeBetween } from '@/components/layout/rowRange'

const ORDER = ['@origin', '@top', '@sk1', '@ex1', '@ex2', '@ex3']

describe('rangeBetween', () => {
  it('spans forward when the anchor is before the target', () => {
    expect(rangeBetween(ORDER, '@sk1', '@ex2')).toEqual(['@sk1', '@ex1', '@ex2'])
  })

  it('spans backward when the anchor is after the target', () => {
    expect(rangeBetween(ORDER, '@ex2', '@sk1')).toEqual(['@sk1', '@ex1', '@ex2'])
  })

  it('is the target alone when anchor and target are equal', () => {
    expect(rangeBetween(ORDER, '@ex1', '@ex1')).toEqual(['@ex1'])
  })

  it('takes the target alone when the anchor is no longer a row', () => {
    // The anchor row was deleted since the last click: a stale anchor must not
    // span a range the user never saw.
    expect(rangeBetween(ORDER, '@gone', '@ex2')).toEqual(['@ex2'])
  })

  it('spans nothing when the target is no longer a row', () => {
    expect(rangeBetween(ORDER, '@sk1', '@gone')).toEqual([])
  })

  it('spans the whole list from its first row to its last', () => {
    expect(rangeBetween(ORDER, '@origin', '@ex3')).toEqual(ORDER)
  })

  it('keeps display order, never selection order', () => {
    expect(rangeBetween(ORDER, '@ex3', '@top')).toEqual(['@top', '@sk1', '@ex1', '@ex2', '@ex3'])
  })
})
