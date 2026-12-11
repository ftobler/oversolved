// Stored YAML can name a feature kind without carrying its payload: the
// document loader validates a payload when one is present, it does not require
// one, and older hand-edited documents are exactly the input the migration
// ladder exists for. Before the union, every mutation guard probed the payload
// itself (`if (!feature?.array)`), so that shape warned and no-opped. The union
// moved the guard onto `kind`, which is stricter than the record it reads; these
// pin that the missing payload still no-ops instead of throwing into the undo
// path. The Rust reducers keep the TypeScript warning's dev-only effect: none.
import { describe, expect, it } from 'vitest'
import type { PartDoc, PartFeature } from '@/types/cad'
import {
  applyAddBooleanTool,
  applyRemoveBooleanTool,
  applyReorderPickField,
  applySetLinearPatternField,
  applySetCircularPatternField,
  applySetHoleField,
} from '@/utils/yamlMutations'
import { applySetHoleSketch } from '@/utils/yamlMutations/featureDefs'

// A record that names a kind but carries no def; only the loader can reject it,
// and it does not, so this cast mirrors what a loaded document can contain.
const kindOnly = (kind: string): PartFeature => ({ id: 'x1', kind }) as unknown as PartFeature

const docWith = (feature: PartFeature): PartDoc => ({ features: [feature] })

const expectNoOpNoThrow = (kind: string, run: (doc: PartDoc) => void): void => {
  const doc = docWith(kindOnly(kind))
  const before = JSON.stringify(doc)
  expect(() => run(doc)).not.toThrow()
  expect(JSON.stringify(doc)).toBe(before)
}

describe('mutations tolerate a kind without its payload', () => {
  it('boolean tool toggles no-op', () => {
    expectNoOpNoThrow('boolean', (doc) => applyAddBooleanTool(doc, 'x1', '@b1'))
    expectNoOpNoThrow('boolean', (doc) => applyRemoveBooleanTool(doc, 'x1', '@b1'))
  })

  it('pattern field setters no-op', () => {
    expectNoOpNoThrow('linear_pattern', (doc) => applySetLinearPatternField(doc, 'x1', 'count', 3))
    expectNoOpNoThrow('circular_pattern', (doc) => applySetCircularPatternField(doc, 'x1', 'angle', 180))
  })

  it('hole field and sketch setters no-op', () => {
    expectNoOpNoThrow('hole', (doc) => applySetHoleField(doc, 'x1', 'diameter', 6))
    expectNoOpNoThrow('hole', (doc) => applySetHoleSketch(doc, 'x1', '@sk1'))
  })

  it('pick-field reorder is a no-op', () => {
    for (const [kind, field] of [['fillet', 'edges'], ['boolean', 'tools'], ['delete_body', 'bodies'], ['extrude', 'sketch'], ['sweep', 'path']] as const) {
      const doc = docWith(kindOnly(kind))
      expect(() => applyReorderPickField(doc, 'x1', field, 0, 1)).not.toThrow()
    }
  })
})
