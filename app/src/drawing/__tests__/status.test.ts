// The drawing status vocabulary over the engine rows and host notes. A view the
// engine calls ok can still carry a message: its own render dropped visible
// lines, which is a warning rather than silence.

import { describe, expect, it } from 'vitest'
import { drawingStatuses, missingSourceMessage, statusMark } from '../status'

const labelOf = (view: string): string => view.toUpperCase()

function input(over: Partial<Parameters<typeof drawingStatuses>[0]> = {}): Parameters<typeof drawingStatuses>[0] {
  return {
    engine: [],
    errors: new Map(),
    missing: new Map(),
    notes: new Map(),
    labelOf,
    ...over,
  }
}

describe('drawingStatuses', () => {
  it('reports an ok view with a render-drop message as a warning', () => {
    const rows = drawingStatuses(input({
      engine: [{ id: 'v1', kind: 'base_view', status: 'ok', message: '2 visible lines not drawn' }],
    }))
    expect(rows).toEqual([{ view: 'v1', level: 'warning', message: 'V1: 2 visible lines not drawn' }])
    expect(statusMark(rows[0]).level).toBe('warning')
  })

  it('keeps a clean ok view off the card', () => {
    expect(drawingStatuses(input({ engine: [{ id: 'v1', kind: 'base_view', status: 'ok' }] }))).toEqual([])
  })

  it('treats a lines-dropped note as a warning', () => {
    const rows = drawingStatuses(input({
      engine: [{ id: 'v1', kind: 'base_view', status: 'ok' }],
      notes: new Map([['v1', { code: 'lines-dropped', message: 'view 0: 2 visible seam lines dropped' }]]),
    }))
    expect(rows[0].level).toBe('warning')
    expect(rows[0].message).toBe('V1: view 0: 2 visible seam lines dropped')
  })

  it('keeps the host note and the engine message in one row', () => {
    const rows = drawingStatuses(input({
      engine: [{ id: 'v1', kind: 'base_view', status: 'ok', message: 'engine message' }],
      notes: new Map([['v1', { code: 'lines-dropped', message: 'note message' }]]),
    }))
    expect(rows).toHaveLength(1)
    expect(rows[0].message).toBe('V1: note message; engine message')
  })

  it('keeps pending and host failures at their own levels', () => {
    const pending = drawingStatuses(input({ engine: [{ id: 'v1', kind: 'base_view', status: 'pending' }] }))
    expect(pending[0].level).toBe('pending')
    const failed = drawingStatuses(input({
      engine: [{ id: 'v1', kind: 'base_view', status: 'pending' }],
      errors: new Map([['v1', 'the projection did not arrive']]),
    }))
    expect(failed[0].level).toBe('error')
  })

  it('maps pending and note rows to no edit-card mark', () => {
    expect(statusMark({ view: 'v1', level: 'pending', message: 'V1: projection pending' }))
      .toEqual({ level: null, message: '' })
    expect(statusMark({ view: 'v1', level: 'note', message: 'V1: informational' }))
      .toEqual({ level: null, message: '' })
    expect(statusMark(undefined)).toEqual({ level: null, message: '' })
  })

  it('names a missing source neutrally, with or without its last known name', () => {
    expect(missingSourceMessage('Machine')).toBe("the source 'Machine' is missing")
    expect(missingSourceMessage('')).toBe('the source is missing')
    const named = drawingStatuses(input({
      engine: [{ id: 'v1', kind: 'base_view', status: 'pending' }],
      missing: new Map([['v1', 'Machine']]),
    }))
    expect(named).toEqual([{ view: 'v1', level: 'error', message: "V1: the source 'Machine' is missing" }])
    const unnamed = drawingStatuses(input({
      engine: [{ id: 'v1', kind: 'base_view', status: 'pending' }],
      missing: new Map([['v1', '']]),
    }))
    expect(unnamed).toEqual([{ view: 'v1', level: 'error', message: 'V1: the source is missing' }])
  })
})
