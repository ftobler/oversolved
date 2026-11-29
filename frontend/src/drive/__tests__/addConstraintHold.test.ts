// The drive's add_constraint accepts `hold` explicitly. It never infers it: a
// script that omits the field gets an ordinary driver, and one that names it on
// a value-bearing or structural row is refused by the same capability gate as
// the document reader.
import { describe, it, expect } from 'vitest'
import { mutationValueViolation } from '../mutationValues'
import { MUTATION_CATALOG } from '../mutationCatalog'

const ctx = { doc: null, fieldSchema: () => null }
const check = (raw: Record<string, unknown>) =>
  mutationValueViolation('add_constraint', { type: 'add_constraint', ...raw }, ctx)

const geom = { featureId: 'sk1', kind: 'parallel', targets: ['$l1', '$l2'], hold: true }

describe('add_constraint hold at the drive boundary', () => {
  it('accepts an explicit hold on a geometric row', () => {
    expect(check(geom)).toBeNull()
  })

  it('refuses hold on a dimension and on a structural geometric row', () => {
    for (const kind of ['length', 'group', 'projection']) {
      const violation = check({ ...geom, kind })
      expect(violation?.code).toBe('invalid-mutation')
      expect(violation?.message).toContain('hold')
    }
  })

  it('refuses a false flag and a flag combined with driven', () => {
    expect(check({ ...geom, hold: false })?.message).toContain('hold must be true')
    expect(check({
      ...geom, kind: 'length', value: 10, driven: true, hold: true,
    })?.message).toContain('hold')
  })

  it('publishes an optional boolean field in the catalog', () => {
    const field = MUTATION_CATALOG.add_constraint.fields.hold
    expect(field).toMatchObject({ type: 'boolean', required: false })
    expect((field as { note?: string }).note).toContain('hold')
  })
})
