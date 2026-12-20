// The sheet editor schemas: Convert owns the one K-factor and defaults it to
// the shared constant; an edge flange has no K-factor row of its own.

import { describe, expect, it } from 'vitest'
import {
  EDITOR_SCHEMAS,
  SHEET_EDGE_FLANGE_SCHEMA,
  SHEET_METAL_START_SCHEMA,
} from '@/components/editors/featureEditorSchemas'
import { DEFAULT_K_FACTOR } from '@/kernel/sheet/defaultKFactor'

describe('the sheet editor schemas', () => {
  it('defaults Convert K-factor to the app default K', () => {
    expect(EDITOR_SCHEMAS.sheet_metal_start).toBe(SHEET_METAL_START_SCHEMA)
    expect(SHEET_METAL_START_SCHEMA.defaults.k_factor).toBe(DEFAULT_K_FACTOR)
    const field = SHEET_METAL_START_SCHEMA.fields.find(entry => entry.key === 'k_factor')
    expect(field?.type === 'number' ? field.default : undefined).toBe(DEFAULT_K_FACTOR)
  })

  it('has no K-factor or Position row on the edge flange', () => {
    expect(EDITOR_SCHEMAS.sheet_edge_flange).toBe(SHEET_EDGE_FLANGE_SCHEMA)
    expect(SHEET_EDGE_FLANGE_SCHEMA.fields.map(field => field.key)).not.toContain('k')
    expect(SHEET_EDGE_FLANGE_SCHEMA.fields.map(field => field.key)).not.toContain('position')
    expect(SHEET_EDGE_FLANGE_SCHEMA.defaults).not.toHaveProperty('k')
    expect(SHEET_EDGE_FLANGE_SCHEMA.defaults).not.toHaveProperty('position')
  })
})
