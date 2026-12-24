// The drawing status vocabulary over the engine rows and host notes. A view the
// engine calls ok can still carry a message: its own render dropped visible
// lines, which is a warning rather than silence.

import { describe, expect, it } from 'vitest'
import type { DrawingDoc } from '@/types/generated/drawing'
import {
  annotationStatusRefs,
  drawingStatuses,
  missingSourceMessage,
  noteStatusRefs,
  rollUpViewStatus,
  statusMark,
} from '../status'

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

  it('warns of a body the section could not cut', () => {
    const rows = drawingStatuses(input({
      engine: [{ id: 'v1', kind: 'section_view', status: 'ok' }],
      notes: new Map([['v1', { code: 'body-not-cut', message: 'Bracket could not be cut' }]]),
    }))
    expect(rows[0].level).toBe('warning')
    expect(rows[0].message).toBe('V1: Bracket could not be cut')
  })

  it('reports a section whose line lost its target as an error', () => {
    const rows = drawingStatuses(input({
      engine: [{ id: 'v1', kind: 'section_view', status: 'error', message: 'Section line lost its target. Delete the section and cut again.' }],
    }))
    expect(rows).toEqual([{ view: 'v1', level: 'error', message: 'V1: Section line lost its target. Delete the section and cut again.' }])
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

  it('reports a lost note leader as an error row in the drawing status vocabulary', () => {
    const rows = drawingStatuses(input({
      engine: [{ id: 'n1', kind: 'note', status: 'error', message: 'Leader target lost' }],
    }))
    expect(rows).toEqual([{ view: 'n1', level: 'error', message: 'Leader target lost' }])
    const pending = drawingStatuses(input({
      engine: [{ id: 'n2', kind: 'note', status: 'pending', message: 'Leader target pending' }],
    }))
    expect(pending).toEqual([{ view: 'n2', level: 'pending', message: 'Leader target pending' }])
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

describe('rollUpViewStatus', () => {
  const dimension = (id: string, label: string, view = 'v1') => ({ id, view, label })

  it('picks error over warning over none and names the worst dimension', () => {
    const own = { view: 'v1', level: 'warning' as const, message: 'V1: approximate projection' }
    const warning = { view: 'd1', level: 'warning' as const, message: 'faint edges' }
    const error = { view: 'd2', level: 'error' as const, message: 'lost its reference' }
    expect(rollUpViewStatus([], 'v1', [])).toBeUndefined()
    expect(rollUpViewStatus([own], 'v1', [])).toEqual(own)
    expect(rollUpViewStatus([warning], 'v1', [dimension('d1', 'Dimension 1')]))
      .toEqual({ view: 'v1', level: 'warning', message: 'Dimension 1: faint edges' })
    expect(rollUpViewStatus([warning, error], 'v1', [
      dimension('d1', 'Dimension 1'),
      dimension('d2', 'Dimension 2'),
    ])).toEqual({ view: 'v1', level: 'error', message: 'Dimension 2: lost its reference' })
    expect(rollUpViewStatus([own, warning, error], 'v1', [
      dimension('d1', 'Dimension 1'),
      dimension('d2', 'Dimension 2'),
    ])).toEqual({ view: 'v1', level: 'error', message: 'Dimension 2: lost its reference' })
  })

  it('keeps the view own warning and engine wording that already names the dimension', () => {
    const own = { view: 'v1', level: 'warning' as const, message: 'V1: approximate projection' }
    const warning = { view: 'd1', level: 'warning' as const, message: 'faint edges' }
    expect(rollUpViewStatus([own, warning], 'v1', [dimension('d1', 'Dimension 1')])).toEqual(own)
    const engine = { view: 'd1', level: 'error' as const, message: 'Dimension 1 in V1 lost its reference' }
    expect(rollUpViewStatus([engine], 'v1', [dimension('d1', 'Dimension 1')])?.message)
      .toBe('Dimension 1 in V1 lost its reference')
  })

  it('rolls a leader note status up to its view row and lists only leader notes', () => {
    const doc: DrawingDoc = {
      oversolved: 1,
      kind: 'drawing',
      features: [
        { kind: 'sheet', id: 's1', sheet: { size: 'A3', orientation: 'landscape', scale: [1, 1], title_block: { title: '', subtitle: '', number: '', revision: '', material: '', tolerances: '', surface_finish: '', drawn_by: '', checked_by: '', approved_by: '' } } },
        { kind: 'base_view', id: 'v1', base_view: { sheet: '@s1', source: { doc_id: 'part-1', kind: 'part' }, orientation: { named: 'front' }, at: [100, 100] } },
        { kind: 'note', id: 'n1', note: { attach: { view: '@v1' }, at: [0, 0], text: 'LEADER', leader: { anchor: { ref: 'q1', role: 'whole' }, at: [0, 0] } } },
        { kind: 'note', id: 'n2', note: { attach: { view: '@v1' }, at: [0, 0], text: 'FREE', leader: { at: [0, 0] } } },
        { kind: 'note', id: 'n3', note: { attach: { sheet: '@s1' }, at: [10, 10], text: 'SHEET', leader: { at: [0, 0] } } },
        { kind: 'text', id: 't1', text: { attach: { view: '@v1' }, at: [0, 0], text: 'TEXT' } },
      ],
    }
    expect(noteStatusRefs(doc)).toEqual([{ id: 'n1', view: 'v1', label: 'Note 1' }])
    expect(annotationStatusRefs(doc).map(ref => ref.id)).toEqual(['n1'])
    const rows = drawingStatuses(input({
      engine: [{ id: 'n1', kind: 'note', status: 'error', message: 'Leader target lost' }],
    }))
    expect(rollUpViewStatus(rows, 'v1', annotationStatusRefs(doc))).toEqual({
      view: 'v1',
      level: 'error',
      message: 'Note 1: Leader target lost',
    })
  })

  it('reports a lost centre mark and rolls it up to its view row', () => {
    const doc: DrawingDoc = {
      oversolved: 1,
      kind: 'drawing',
      features: [
        { kind: 'sheet', id: 's1', sheet: { size: 'A3', orientation: 'landscape', scale: [1, 1], title_block: { title: '', subtitle: '', number: '', revision: '', material: '', tolerances: '', surface_finish: '', drawn_by: '', checked_by: '', approved_by: '' } } },
        { kind: 'base_view', id: 'v1', base_view: { sheet: '@s1', source: { doc_id: 'part-1', kind: 'part' }, orientation: { named: 'front' }, at: [100, 100] } },
        { kind: 'centre_mark', id: 'm1', centre_mark: { view: '@v1', anchor: { ref: 'q1', role: 'center' } } },
      ],
    }
    expect(annotationStatusRefs(doc)).toEqual([{ id: 'm1', view: 'v1', label: 'Centre mark 1' }])
    const rows = drawingStatuses(input({
      engine: [{ id: 'm1', kind: 'centre_mark', status: 'error', message: 'Centre mark target lost' }],
    }))
    expect(rows).toEqual([{ view: 'm1', level: 'error', message: 'Centre mark target lost' }])
    expect(rollUpViewStatus(rows, 'v1', annotationStatusRefs(doc))).toEqual({
      view: 'v1',
      level: 'error',
      message: 'Centre mark 1: Centre mark target lost',
    })
    const pending = drawingStatuses(input({
      engine: [{ id: 'm2', kind: 'centre_mark', status: 'pending' }],
    }))
    expect(pending).toEqual([{ view: 'm2', level: 'pending', message: 'Centre mark target pending' }])
  })

  it('keeps pending and note rows unmarked and ignores another view dimension', () => {
    const pending = { view: 'd1', level: 'pending' as const, message: 'Dimension 1 waits for the projection' }
    const rolled = rollUpViewStatus([pending], 'v1', [dimension('d1', 'Dimension 1')])
    expect(rolled?.level).toBe('pending')
    expect(statusMark(rolled)).toEqual({ level: null, message: '' })
    const other = { view: 'd1', level: 'error' as const, message: 'lost its reference' }
    expect(rollUpViewStatus([other], 'v1', [dimension('d1', 'Dimension 1', 'v2')])).toBeUndefined()
  })
})
