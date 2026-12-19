// A constraint name is optional and only a dimension carries one; a document
// without names loads and saves with no added key.
import { describe, it, expect } from 'vitest'
import { stringify as stringifyYaml } from 'yaml'
import { loadPartDoc, loadPartDocText } from '@/persistence/docSchema'
import type { PartConstraint } from '@/types/cad'

function doc(constraint: PartConstraint) {
  return {
    version: 1,
    kind: 'part',
    features: [{
      id: 'sk', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'l1', kind: 'line' }],
      initial: { l1: [0, 0, 10, 0] },
      constraints: [constraint],
    }],
  }
}

const flat = (r: ReturnType<typeof loadPartDoc>) => r.ok ? null : `${r.error.field}: ${r.error.message}`

describe('named dimensions at the document boundary', () => {
  it('loads and round-trips a named dimension unchanged', () => {
    const input = stringifyYaml(doc({ id: 'c1', kind: 'length', target: '$l1', value: 10, name: 'slot_len' }))
    const loaded = loadPartDocText(input)
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    const feature = loaded.doc.features?.[0]
    expect(feature?.kind === 'sketch' && feature.constraints?.[0].name).toBe('slot_len')
    const saved = stringifyYaml(loaded.doc)
    const reloaded = loadPartDocText(saved)
    expect(reloaded.ok).toBe(true)
    if (!reloaded.ok) return
    expect(stringifyYaml(reloaded.doc)).toBe(saved)
  })

  it('leaves an unnamed document without a name key', () => {
    const loaded = loadPartDoc(doc({ id: 'c1', kind: 'length', target: '$l1', value: 10 }))
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    expect(JSON.stringify(loaded.doc)).not.toContain('"name"')
    expect(stringifyYaml(loaded.doc)).not.toMatch(/\bname:/)
  })

  it('refuses a name on a geometric row and an empty name', () => {
    const geometric = flat(loadPartDoc(doc({ id: 'c1', kind: 'horizontal', target: '$l1', name: 'width' })))
    expect(geometric).toContain('.name')
    expect(geometric).toContain('only valid on a dimension constraint')
    const empty = flat(loadPartDoc(doc({ id: 'c1', kind: 'length', target: '$l1', value: 10, name: '  ' })))
    expect(empty).toContain('.name')
    expect(empty).toContain('must not be empty')
  })
})
