// Every editor field that names a whole body writes a value straight into the
// document, so the transform on it decides what the kernel will later have to
// resolve. `merge_target` used to have its own transform that turned the `?`
// query of a body pick into `'@body_' + <everything before the first slash>` --
// `?4;@ex1:solid` became the literal body id `@body_4;@ex1:solid`, persisted,
// and unresolvable. This pins that the body-naming fields all use the one
// transform that leaves body-exact refs alone.
import { describe, it, expect } from 'vitest'
import { EDITOR_SCHEMAS } from '@/components/editors/featureEditorSchemas'
import type { FeatureEditorSchema } from '@/components/editors/FeatureEditor'

const PART_FIELD_KEYS = new Set(['merge_target', 'source_body', 'target_body'])

function partFields(): { kind: string; key: string; transform?: (id: string) => string }[] {
  const out: { kind: string; key: string; transform?: (id: string) => string }[] = []
  for (const [kind, schema] of Object.entries(EDITOR_SCHEMAS as Record<string, FeatureEditorSchema>)) {
    for (const field of schema.fields) {
      if (field.type === 'pick' && PART_FIELD_KEYS.has(field.key)) {
        out.push({ kind, key: field.key, transform: field.transform })
      }
    }
  }
  return out
}

describe('body-naming pick fields', () => {
  it('covers every schema that has one', () => {
    // extrude, revolve, sweep, wrap (merge_target) + shell (source_body) + every
    // pattern kind (source_body, the feature subject's target_body and the Part
    // subject's merge target, which shares the key; the instance pattern also
    // has the Cut target part row sharing target_body) + the mirror's feature
    // subject (target_body).
    expect(partFields().map(f => `${f.kind}.${f.key}`).sort()).toEqual([
      'circular_pattern.source_body',
      'circular_pattern.target_body',
      'circular_pattern.target_body',
      'curve_pattern.source_body',
      'curve_pattern.target_body',
      'curve_pattern.target_body',
      'extrude.merge_target',
      'instance_pattern.source_body',
      'instance_pattern.target_body',
      'instance_pattern.target_body',
      'instance_pattern.target_body',
      'linear_pattern.source_body',
      'linear_pattern.target_body',
      'linear_pattern.target_body',
      'mirror.target_body',
      'revolve.merge_target',
      'shell.source_body',
      'sweep.merge_target',
      'wrap.merge_target',
    ])
  })

  it('persists a body-exact "?" pick verbatim, never a minted "@body_" id', () => {
    const picked = '?4;@body_ex1_1@ex1:face'
    for (const { kind, key, transform } of partFields()) {
      expect(transform, `${kind}.${key} has no transform`).toBeTypeOf('function')
      expect(transform!(picked), `${kind}.${key}`).toBe(picked)
    }
  })

  it('keeps a split sibling id whole', () => {
    for (const { kind, key, transform } of partFields()) {
      expect(transform!('@body_ex1_1/face/0'), `${kind}.${key}`).toBe('@body_ex1_1')
    }
  })
})
