import { describe, it, expect } from 'vitest'
import { toPartBundle } from '@/kernel/partBundle'
import { importStepPartIds, partRefsFromBundle } from '@/utils/partRefs'
import type { PartResult } from '@/types/cad'

function emptyPart(id: string): PartResult {
  return { id, created_by: 'ex1', modified_by: [] }
}

describe('partRefsFromBundle', () => {
  it('lists the bundle bodies in order with stored part names and fallbacks', () => {
    const bundle = toPartBundle('doc-1', 'h', {
      body_a: emptyPart('body_a'),
      body_b: emptyPart('body_b'),
    }, { body_b: { name: 'Bracket B' } })
    expect(partRefsFromBundle(bundle, { part_style: { body_b: { name: 'Bracket B' } } })).toEqual([
      { docId: 'doc-1', partId: 'body_a', name: 'part 1', index: 0 },
      { docId: 'doc-1', partId: 'body_b', name: 'Bracket B', index: 1 },
    ])
  })

  it('returns an empty list for a zero-part document', () => {
    const bundle = toPartBundle('doc-1', 'h', {})
    expect(partRefsFromBundle(bundle, {})).toEqual([])
  })
})

describe('importStepPartIds', () => {
  it('matches the registerSplitParts naming for zero, one and several solids', () => {
    expect(importStepPartIds('imp', 0)).toEqual(['body_imp'])
    expect(importStepPartIds('imp', 1)).toEqual(['body_imp'])
    expect(importStepPartIds('imp', 3)).toEqual(['body_imp', 'body_imp_1', 'body_imp_2'])
  })
})
