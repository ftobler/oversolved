// @vitest-environment node
//
// A pending derive row must not survive a headless run as grey data the ok
// predicate ignores. The reply maps it to a named error row; a host missing
// source is an error too, and the source doc id is the last-resort label.

import { describe, expect, it } from 'vitest'
import type { DrawingDoc } from '@/types/generated/drawing'
import type { ProjectionHostState } from '@/drawing/projectionHost'
import { drawingFeatureRows } from '../headlessDrawing'

const DOC: DrawingDoc = {
  oversolved: 1,
  kind: 'drawing',
  standard: 'iso',
  features: [{
    kind: 'base_view',
    id: 'v1',
    base_view: {
      sheet: '@s1',
      source: { doc_id: 'part-1', kind: 'part' },
      orientation: { named: 'front' },
      at: [100, 100],
    },
  }],
}

function state(overrides: Partial<ProjectionHostState> = {}): ProjectionHostState {
  return {
    revision: 0,
    errors: new Map(),
    missing: new Map(),
    notes: new Map(),
    ...overrides,
  }
}

describe('drawing feature rows', () => {
  it('maps a surviving pending row to an error row', () => {
    const rows = drawingFeatureRows(DOC, [{ id: 'v1', kind: 'base_view', status: 'pending', message: 'projection pending' }], state())
    expect(rows).toEqual([{ id: 'v1', kind: 'base_view', status: 'error', message: 'v1: projection pending' }])
  })

  it('names a missing source by doc id', () => {
    const rows = drawingFeatureRows(DOC, [{ id: 'v1', kind: 'base_view', status: 'pending' }], state({ missing: new Map([['v1', 'part-1']]) }))
    expect(rows).toHaveLength(1)
    expect(rows[0]!.status).toBe('error')
    expect(rows[0]!.message).toContain('part-1')
  })

  it('keeps a host projection error', () => {
    const rows = drawingFeatureRows(DOC, [{ id: 'v1', kind: 'base_view', status: 'ok' }], state({ errors: new Map([['v1', 'HLR exploded']]) }))
    expect(rows).toEqual([{ id: 'v1', kind: 'base_view', status: 'error', message: 'v1: HLR exploded' }])
  })
})
