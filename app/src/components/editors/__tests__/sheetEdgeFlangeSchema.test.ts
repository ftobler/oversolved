// The edge-flange form schema: the Edges pick accepts outline edge queries and
// straight sketch lines, storing the sketch pick in the canonical slash form
// and refusing arcs/splines by name before the build sees them. Convert owns
// the one K-factor and defaults it to the shared constant; an edge flange has
// no K-factor row of its own.
import { describe, it, expect } from 'vitest'
import {
  EDITOR_SCHEMAS,
  SHEET_EDGE_FLANGE_SCHEMA,
  SHEET_METAL_START_SCHEMA,
  edgeFlangePickRefusal,
} from '@/components/editors/featureEditorSchemas'
import type { PickFieldDef } from '@/components/editors/widgets/fieldTypes'
import type { PartFeature } from '@/types/cad'
import { DEFAULT_K_FACTOR } from '@/kernel/sheet/defaultKFactor'

const FEATURES: PartFeature[] = [
  {
    id: 'sk1', kind: 'sketch',
    entities: [
      { id: 'l1', kind: 'line' }, { id: 'a1', kind: 'arc' }, { id: 's1', kind: 'spline' },
    ],
    initial: { l1: [0, 0, 10, 0], a1: [0, 0, 5, 0, 90], s1: [0, 0, 1, 1, 2, 2, 3, 3] },
  },
  {
    id: 'sk2', kind: 'sketch',
    entities: [{ id: 'l1', kind: 'line' }],
    initial: { l1: [0, 0, 10, 0] },
  },
]

const edgesField = (): PickFieldDef => {
  const field = SHEET_EDGE_FLANGE_SCHEMA.fields.find((candidate) => candidate.type === 'pick' && candidate.key === 'edges')
  if (field === undefined || field.type !== 'pick') throw new Error('no edges pick field')
  return field
}

describe('SHEET_EDGE_FLANGE_SCHEMA', () => {
  it('is registered under sheet_edge_flange', () => {
    expect(EDITOR_SCHEMAS.sheet_edge_flange).toBe(SHEET_EDGE_FLANGE_SCHEMA)
  })

  it('stores a sketch line pick as its absolute slash ref and leaves edge queries alone', () => {
    const transform = edgesField().transform!
    expect(transform('entity:sk1:l1')).toBe('@sk1/l1')
    expect(transform('edge:ex1:?4;@ex1:straightedge')).toBe('?4;@ex1:straightedge')
    expect(transform('?4;@body_ex1:straightedge')).toBe('?4;@body_ex1:straightedge')
  })

  it('accepts outline edge queries and sketch lines, and refuses arcs and splines by name', () => {
    const validate = edgesField().validatePick!
    expect(validate('?15;@ex1:straightedge', FEATURES)).toBeNull()
    expect(validate('entity:sk1:l1', FEATURES)).toBeNull()
    expect(validate('entity:sk2:l1', FEATURES)).toBeNull()
    expect(validate('entity:sk1:a1', FEATURES)).toBe('a flange runs along a straight line')
    expect(validate('entity:sk1:s1', FEATURES)).toBe('a flange runs along a straight line')
    expect(validate('vertex:sk1:l1:start', FEATURES)).toBe('a flange runs along a straight line')
    expect(validate('@body_ex1/edge/3', FEATURES)).toBe('this edge has no named query')
    expect(validate('face:ex1:?4;@ex1:flatface', FEATURES)).toBe('pick an edge or a sketch line')
  })

  it('refuses a sketch entity the same way through the exported rule without features', () => {
    expect(edgeFlangePickRefusal('?4;@ex1:straightedge')).toBeNull()
    expect(edgeFlangePickRefusal('entity:sk1:l1')).toBeNull()
    expect(edgeFlangePickRefusal('vertex:sk1:l1:start')).toBe('a flange runs along a straight line')
    expect(edgeFlangePickRefusal('face:ex1:?4;@ex1:flatface')).toBe('pick an edge or a sketch line')
  })

  it('offers start and end offset rows after Length as non-negative lengths', () => {
    const keys = SHEET_EDGE_FLANGE_SCHEMA.fields.map((field) => field.key)
    expect(keys.indexOf('start_offset')).toBe(keys.indexOf('length') + 1)
    expect(keys.indexOf('end_offset')).toBe(keys.indexOf('length') + 2)
    for (const key of ['start_offset', 'end_offset']) {
      const field = SHEET_EDGE_FLANGE_SCHEMA.fields.find((candidate) => candidate.key === key)
      expect(field).toBeDefined()
      expect(field!.type).toBe('number')
      if (field!.type !== 'number') continue
      expect(field!.quantity).toBe('length')
      expect(field!.validate!(-1)).toMatch(/0 or more/)
      expect(field!.validate!(0)).toBeNull()
    }
  })
})

describe('the sheet editor schemas', () => {
  it('defaults Convert K-factor to the app default K', () => {
    expect(EDITOR_SCHEMAS.sheet_metal_start).toBe(SHEET_METAL_START_SCHEMA)
    expect(SHEET_METAL_START_SCHEMA.defaults.k_factor).toBe(DEFAULT_K_FACTOR)
    const field = SHEET_METAL_START_SCHEMA.fields.find(entry => entry.key === 'k_factor')
    expect(field?.type === 'number' ? field.default : undefined).toBe(DEFAULT_K_FACTOR)
  })

  it('has no K-factor or Position row on the edge flange', () => {
    expect(SHEET_EDGE_FLANGE_SCHEMA.fields.map(field => field.key)).not.toContain('k')
    expect(SHEET_EDGE_FLANGE_SCHEMA.fields.map(field => field.key)).not.toContain('position')
    expect(SHEET_EDGE_FLANGE_SCHEMA.defaults).not.toHaveProperty('k')
    expect(SHEET_EDGE_FLANGE_SCHEMA.defaults).not.toHaveProperty('position')
  })
})
