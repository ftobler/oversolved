// A mate reference names a part instance, but the instance carries no name of
// its own: the name lives in the workspace document. Two placements of one part
// document therefore need a render ordinal so the chips and the tree can tell
// them apart, without writing that ordinal into the document.

import { describe, it, expect } from 'vitest'
import type { PartInstance } from '@/types/cad'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import { instanceLabel, partInstanceLabel } from '@/utils/instanceLabel'

function instance(handle: string, docId: string): PartInstance {
  return {
    handle,
    doc_id: docId,
    doc_rev: 0,
    transform: { ...IDENTITY_TRANSFORM },
    visible: true,
  }
}

describe('instanceLabel', () => {
  it('names a lone instance by its part document', () => {
    expect(instanceLabel([instance('h1', 'doc-x')], { 'doc-x': 'Bracket' }, 'h1')).toBe('Bracket')
  })

  it('numbers instances sharing a document in authored order', () => {
    const instances = [instance('h1', 'doc-x'), instance('h2', 'doc-x')]
    const names = { 'doc-x': 'X' }
    expect(instanceLabel(instances, names, 'h1')).toBe('X')
    expect(instanceLabel(instances, names, 'h2')).toBe('X (2)')
  })

  it('follows the current authored order when a middle instance is deleted', () => {
    // The ordinal is a view of the instances still in the document, never a
    // persisted index: deleting the first of three must not renumber the rest
    // into a gap ("X", "X (3)").
    const instances = [instance('h1', 'doc-x'), instance('h3', 'doc-x')]
    const names = { 'doc-x': 'X' }
    expect(instanceLabel(instances, names, 'h1')).toBe('X')
    expect(instanceLabel(instances, names, 'h3')).toBe('X (2)')
  })

  it('gives no ordinal to instances of different documents', () => {
    const instances = [instance('h1', 'doc-x'), instance('h2', 'doc-y')]
    const names = { 'doc-x': 'Bracket', 'doc-y': 'Plate' }
    expect(instanceLabel(instances, names, 'h1')).toBe('Bracket')
    expect(instanceLabel(instances, names, 'h2')).toBe('Plate')
  })

  it('only counts top-level instances of the same document', () => {
    const instances = [
      instance('h1', 'doc-x'), instance('h2', 'doc-y'), instance('h3', 'doc-x'),
    ]
    const names = { 'doc-x': 'X', 'doc-y': 'Y' }
    expect(instanceLabel(instances, names, 'h2')).toBe('Y')
    expect(instanceLabel(instances, names, 'h3')).toBe('X (2)')
  })

  it('says Missing part when the workspace has no name for the document', () => {
    expect(instanceLabel([instance('h1', 'doc-x')], {}, 'h1')).toBe('Missing part')
  })

  it('numbers missing documents so two ghost rows stay distinct', () => {
    const instances = [instance('h1', 'gone-a'), instance('h2', 'gone-b')]
    expect(instanceLabel(instances, {}, 'h1')).toBe('Missing part')
    expect(instanceLabel(instances, {}, 'h2')).toBe('Missing part (2)')
  })

  it('keeps a named document by its name and numbers only the missing rows', () => {
    const instances = [
      instance('h1', 'gone-a'),
      instance('h2', 'live'),
      instance('h3', 'gone-b'),
    ]
    const names = { live: 'Bracket' }
    expect(instanceLabel(instances, names, 'h1')).toBe('Missing part')
    expect(instanceLabel(instances, names, 'h2')).toBe('Bracket')
    expect(instanceLabel(instances, names, 'h3')).toBe('Missing part (2)')
  })

  it('returns undefined for a handle the document no longer holds', () => {
    expect(instanceLabel([], {}, 'missing')).toBeUndefined()
  })

  it('names multi-part instances by document and part, with ordinals per part', () => {
    const a1: PartInstance = { ...instance('h1', 'doc-x'), part_id: 'body_a' }
    const a2: PartInstance = { ...instance('h2', 'doc-x'), part_id: 'body_a' }
    const b1: PartInstance = { ...instance('h3', 'doc-x'), part_id: 'body_b' }
    const refs = {
      'doc-x': [
        { docId: 'doc-x', partId: 'body_a', name: 'Bracket', index: 0 },
        { docId: 'doc-x', partId: 'body_b', name: 'Plate', index: 1 },
      ],
    }
    const names = { 'doc-x': 'Kit' }
    expect(instanceLabel([a1, a2, b1], names, 'h1', refs)).toBe('Kit: Bracket')
    expect(instanceLabel([a1, a2, b1], names, 'h2', refs)).toBe('Kit: Bracket (2)')
    expect(instanceLabel([a1, a2, b1], names, 'h3', refs)).toBe('Kit: Plate')
  })

  it('marks a missing part by name without falling back to another part', () => {
    const gone: PartInstance = { ...instance('h1', 'doc-x'), part_id: 'body_gone' }
    const refs = {
      'doc-x': [{ docId: 'doc-x', partId: 'body_a', name: 'Bracket', index: 0 }],
    }
    expect(instanceLabel([gone], { 'doc-x': 'Kit' }, 'h1', refs)).toBe('Missing part')
  })
})

describe('partInstanceLabel', () => {
  it('uses labelFor when it knows the row', () => {
    const instances = [instance('h1', 'doc-x')]
    expect(partInstanceLabel(instances, instances[0], () => 'Bracket')).toBe('Bracket')
  })

  it('falls back to Missing part without an id and numbers the unnamed rows', () => {
    const instances = [instance('h1', 'doc-x'), instance('h2', 'doc-y')]
    expect(partInstanceLabel(instances, instances[0], () => undefined)).toBe('Missing part')
    expect(partInstanceLabel(instances, instances[1], () => undefined)).toBe('Missing part (2)')
    expect(partInstanceLabel(instances, instances[0])).toBe('Missing part')
  })
})
