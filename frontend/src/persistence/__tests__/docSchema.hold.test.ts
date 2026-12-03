// The document boundary treats `hold` like `driven`: a true-or-absent flag on
// the kinds that can carry it, and a field-named refusal everywhere else. The
// MCP JSON schema publishes the same field so a script author can see it.
import { describe, it, expect } from 'vitest'
import { loadPartDoc } from '@/persistence/docSchema'
import { PART_DOC_SCHEMA } from '@/persistence/partDocSchema'

function doc(constraint: Record<string, unknown>) {
  return {
    version: 1,
    kind: 'part',
    features: [{
      id: 'sk', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'L0', kind: 'line' }, { id: 'L2', kind: 'line' }],
      initial: { L0: [0, 0, 10, 0], L2: [0, 5, 10, 5] },
      constraints: [constraint],
    }],
  }
}

const flat = (r: ReturnType<typeof loadPartDoc>) => r.ok ? null : `${r.error.field}: ${r.error.message}`

describe('held constraints at the document boundary', () => {
  it('loads and round-trips a held parallel', () => {
    const c = { id: 'c1', kind: 'parallel', a: '$L0', b: '$L2', hold: true }
    const loaded = loadPartDoc(doc(c))
    expect(loaded.ok).toBe(true)
    const feature = loaded.ok ? loaded.doc.features?.[0] : undefined
    expect(feature?.kind === 'sketch' && feature.constraints?.[0].hold).toBe(true)
    expect(JSON.stringify(loaded.ok ? loaded.doc : null)).toContain('"hold":true')
  })

  it('refuses hold on a dimension and on a structural geometric row', () => {
    for (const kind of ['length', 'group', 'projection']) {
      const error = flat(loadPartDoc(doc({ id: 'c1', kind, target: '$L0', hold: true })))
      expect(error).toContain('.hold')
    }
  })

  it('refuses a false or numeric flag', () => {
    expect(flat(loadPartDoc(doc({ id: 'c1', kind: 'parallel', a: '$L0', b: '$L2', hold: false }))))
      .toContain('must be true when present')
    expect(flat(loadPartDoc(doc({ id: 'c1', kind: 'parallel', a: '$L0', b: '$L2', hold: 1 }))))
      .toContain('must be true when present')
  })

  it('publishes hold in the part-document JSON schema', () => {
    const schema = PART_DOC_SCHEMA as unknown as {
      properties: { features: { items: { oneOf: Array<{ properties: Record<string, unknown> }> } } }
    }
    const sketch = schema.properties.features.items.oneOf.find(branch =>
      (branch.properties.kind as { const?: string } | undefined)?.const === 'sketch')
    expect(sketch).toBeDefined()
    const constraints = (sketch!.properties.constraints as { items: { properties: Record<string, unknown> } }).items
    expect(constraints.properties.hold).toMatchObject({ const: true })
    expect((constraints.properties.hold as { description?: string }).description)
      .toContain('rules out another')
  })
})
