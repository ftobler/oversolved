// The version-12 legacy sketch-frame stamp: a sketch saved before the world-up
// frame rule whose plane is not a builtin gets `frame_rule: legacy` so its
// stored local geometry keeps its old world pose and horizontal/vertical
// meaning. Builtin sketches, already-stamped rows and current-version sketches
// stay untouched.
import { describe, it, expect } from 'vitest'
import { CURRENT_DOC_VERSION, loadPartDoc, migrate } from '@/persistence/docSchema'
import { FEATURE_SCHEMA_BY_KIND } from '@/persistence/partDocSchema'

describe('the version-12 sketch frame stamp', () => {
  it('is behind the ladder current version', () => {
    expect(CURRENT_DOC_VERSION).toBe(12)
  })

  it('stamps a non-builtin sketch and leaves builtins alone', () => {
    const doc = {
      version: 11,
      kind: 'part',
      features: [
        { id: 'skFace', kind: 'sketch', plane: '?15,4,9;@u|u_face:flatface' },
        { id: 'skPlane', kind: 'sketch', plane: '@pl1' },
        { id: 'skFront', kind: 'sketch', plane: '@builtin_plane_front' },
        { id: 'skTop', kind: 'sketch', plane: 'Top' },
        { id: 'skUnplaced', kind: 'sketch' },
        { id: 'skStamped', kind: 'sketch', plane: '?face', frame_rule: 'legacy' },
        { id: 'pl1', kind: 'plane', definition: { mode: 'on_face', face: '?face' } },
      ],
    }
    const result = loadPartDoc(doc)
    expect(result.ok, JSON.stringify(!result.ok ? result.error : null)).toBe(true)
    if (!result.ok) return
    const features = result.doc.features as Array<Record<string, unknown>>
    expect(features[0].frame_rule).toBe('legacy')
    expect(features[1].frame_rule).toBe('legacy')
    expect(features[2]).not.toHaveProperty('frame_rule')
    expect(features[3]).not.toHaveProperty('frame_rule')
    expect(features[4]).not.toHaveProperty('frame_rule')
    expect(features[5].frame_rule).toBe('legacy')
    expect(features[6].frame_rule).toBe('legacy')
    expect(result.migrations).toContain('sketch-frame-legacy')
  })

  it('leaves a current-version sketch on a face unstamped so the new rule applies', () => {
    const doc = {
      version: CURRENT_DOC_VERSION,
      kind: 'part',
      features: [{ id: 'skFace', kind: 'sketch', plane: '?15,4,9;@u|u_face:flatface' }],
    }
    const result = loadPartDoc(doc)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.doc.features?.[0]).not.toHaveProperty('frame_rule')
    expect(result.migrations).toEqual([])
  })

  it('is idempotent when a migrated document is loaded again', () => {
    const first = loadPartDoc({
      version: 11,
      kind: 'part',
      features: [{ id: 'skFace', kind: 'sketch', plane: '?face' }],
    })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const second = loadPartDoc({ ...first.doc, version: 12 })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.migrations).toEqual([])
    expect((second.doc.features as Array<Record<string, unknown>>)[0].frame_rule).toBe('legacy')
  })

  it('skips a current-version document that already carries the stamp', () => {
    const doc = {
      version: CURRENT_DOC_VERSION,
      kind: 'part',
      features: [{ id: 'skFace', kind: 'sketch', plane: '?face', frame_rule: 'legacy' }],
    }
    expect(migrate(doc, CURRENT_DOC_VERSION)).toEqual([])
    expect(doc.features[0].frame_rule).toBe('legacy')
  })

  it('publishes frame_rule on the sketch schema with only the legacy value', () => {
    const sketch = FEATURE_SCHEMA_BY_KIND.sketch.properties as Record<string, Record<string, unknown>>
    expect(sketch.frame_rule).toMatchObject({ const: 'legacy' })
  })
})
