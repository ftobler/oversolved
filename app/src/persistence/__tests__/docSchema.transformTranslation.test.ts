// The transform's translation kind fields at the document boundary: the
// schema validates enum, ref, expression and boolean shapes, and an unknown
// kind spelling is refused by field rather than reaching the kernel.
import { describe, it, expect } from 'vitest'
import { loadPartDoc } from '@/persistence/docSchema'
import type { TransformFeatureDef } from '@/types/cad'

function doc(transform: unknown): Record<string, unknown> {
  return { kind: 'part', features: [{ id: 'tr1', kind: 'transform', transform }] }
}

function loadedTransform(payload: unknown): Record<string, unknown> | null {
  const result = loadPartDoc(doc(payload))
  if (!result.ok) return null
  const feature = (result.doc.features as Record<string, unknown>[])[0]
  return feature.transform as Record<string, unknown>
}

describe('transform translation kind document validation', () => {
  it('accepts and round-trips every kind field', () => {
    const payload = {
      bodies: ['@b1'],
      kind: 'direction_distance',
      direction_query: '@b1/edge/0',
      distance: 'pitch / 2',
      invert: true,
      translation_from: '@builtin_origin',
      translation_to: '@sk1/p1/xy',
    }
    expect(loadedTransform(payload)).toEqual(payload)
    const typed: TransformFeatureDef = {
      bodies: ['@b1'], kind: 'target', translation_from: '@builtin_origin',
    }
    expect(typed.kind).toBe('target')
  })

  it('refuses an unknown kind by field', () => {
    const result = loadPartDoc(doc({ bodies: ['@b1'], kind: 'sideways' }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('features[0].transform.kind')
    expect(result.error.message).toContain('sideways')
  })

  it('refuses a non-boolean invert and non-ref direction_query', () => {
    const invert = loadPartDoc(doc({ bodies: ['@b1'], invert: 'yes' }))
    expect(invert.ok).toBe(false)
    if (!invert.ok) expect(invert.error.field).toBe('features[0].transform.invert')
    const query = loadPartDoc(doc({ bodies: ['@b1'], direction_query: 5 }))
    expect(query.ok).toBe(false)
    if (!query.ok) expect(query.error.field).toBe('features[0].transform.direction_query')
  })
})
