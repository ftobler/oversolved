// The pure view-to-sheet mapping and the per-sheet render-group filter: one
// rule shared by the tree, the canvas and the editor's active-sheet state.

import { describe, expect, it } from 'vitest'
import type { DrawingDoc, TitleBlock } from '@/types/generated/drawing'
import {
  effectiveProjection,
  featureLabel,
  BASE_VIEW_ON_OTHER_SHEET,
  groupsForSheet,
  NO_BASE_VIEW_TO_PROJECT,
  projectionParent,
  resolveActiveSheet,
  rootBaseView,
  sheetOfFeature,
  sheetOfView,
  viewPlacement,
} from '../viewModel'

const EMPTY_BLOCK: TitleBlock = {
  title: '',
  subtitle: '',
  number: '',
  revision: '',
  material: '',
  tolerances: '',
  surface_finish: '',
  drawn_by: '',
  checked_by: '',
  approved_by: '',
}

function docWithTwoSheets(): DrawingDoc {
  return {
    oversolved: 1,
    kind: 'drawing',
    features: [
      { id: 's1', kind: 'sheet', sheet: { size: 'A3', orientation: 'landscape', scale: [1, 1], title_block: EMPTY_BLOCK } },
      { id: 's2', kind: 'sheet', sheet: { size: 'A4', orientation: 'portrait', scale: [1, 1], title_block: EMPTY_BLOCK } },
      { id: 'v1', kind: 'base_view', base_view: { sheet: '@s1', source: { doc_id: 'part-1', kind: 'part' }, orientation: { named: 'front' }, at: [100, 100] } },
      { id: 'p1', kind: 'projected_view', projected_view: { parent: '@v1', from: 'right', offset: 60 } },
      {
        id: 'sec1',
        kind: 'section_view',
        section_view: {
          parent: '@v1',
          line: { type: 'at', orientation: 'vertical', position: 0 },
          from: 'left',
          offset: 60,
        },
      },
      {
        id: 'd1',
        kind: 'detail_view',
        detail_view: {
          parent: '@v1',
          center: [0, 0],
          radius: 10,
          scale: [2, 1],
          sheet: '@s2',
          at: [80, 80],
        },
      },
      { id: 'n1', kind: 'note', note: { attach: { sheet: '@s1' }, at: [10, 10], text: 'SHEET NOTE', leader: { at: [0, 0] } } },
      { id: 'n2', kind: 'note', note: { attach: { view: '@p1' }, at: [0, 0], text: 'VIEW NOTE', leader: { at: [0, 0] } } },
      { id: 'n3', kind: 'note', note: { attach: { view: '@d1' }, at: [0, 0], text: 'DETAIL NOTE', leader: { at: [0, 0] } } },
    ],
  }
}

describe('view-to-sheet mapping', () => {
  it('reads base and detail sheets directly and projected and section sheets via the parent chain', () => {
    const doc = docWithTwoSheets()
    expect(sheetOfView(doc, 'v1')).toBe('s1')
    expect(sheetOfView(doc, 'p1')).toBe('s1')
    expect(sheetOfView(doc, 'sec1')).toBe('s1')
    expect(sheetOfView(doc, 'd1')).toBe('s2')
    expect(sheetOfView(doc, 'missing')).toBeNull()
  })

  it('maps tree features to their sheet, including sheet and view notes', () => {
    const doc = docWithTwoSheets()
    expect(sheetOfFeature(doc, 's2')).toBe('s2')
    expect(sheetOfFeature(doc, 'sec1')).toBe('s1')
    expect(sheetOfFeature(doc, 'n1')).toBe('s1')
    expect(sheetOfFeature(doc, 'n2')).toBe('s1')
    expect(sheetOfFeature(doc, 'n3')).toBe('s2')
  })

  it('falls back to the first sheet when the active one is gone', () => {
    const doc = docWithTwoSheets()
    expect(resolveActiveSheet(doc, 's2')?.id).toBe('s2')
    expect(resolveActiveSheet(doc, null)?.id).toBe('s1')
    expect(resolveActiveSheet(doc, 'deleted')?.id).toBe('s1')
  })

  it('places an isometric view at its parent plus its shift in both projection angles', () => {
    const doc = docWithTwoSheets()
    doc.features.push({
      id: 'pd',
      kind: 'projected_view',
      projected_view: { parent: '@v1', from: 'above_right', shift: [80, -10] },
    })
    // The stored form of a diagonal before the free shift has no place.
    doc.features.push({
      id: 'old',
      kind: 'projected_view',
      projected_view: { parent: '@v1', from: 'above_left', offset: 60 },
    })
    for (const angle of [undefined, 'third_angle'] as const) {
      const positioned = angle === undefined ? doc : { ...doc, projection: angle }
      expect(viewPlacement(positioned, 'pd')).toEqual([180, 90])
      expect(viewPlacement(positioned, 'old')).toBeNull()
    }
    expect(viewPlacement(doc, 'p1')).toEqual([40, 100])
    expect(viewPlacement({ ...doc, projection: 'third_angle' }, 'p1')).toEqual([160, 100])
  })
})

describe('projectionParent', () => {
  it('resolves every view kind on the active sheet to its root base view', () => {
    const doc = docWithTwoSheets()
    for (const view of ['v1', 'p1', 'sec1']) {
      expect(projectionParent(doc, view, 's1')).toEqual({ ok: true, parent: 'v1' })
    }
  })

  it('walks a section of a projected view back to the base view', () => {
    const doc = docWithTwoSheets()
    doc.features.push({
      id: 'sec2',
      kind: 'section_view',
      section_view: { parent: '@p1', line: { type: 'at', orientation: 'horizontal', position: 0 }, from: 'above', offset: 60 },
    })
    expect(rootBaseView(doc, 'sec2')?.id).toBe('v1')
    expect(projectionParent(doc, 'sec2', 's1')).toEqual({ ok: true, parent: 'v1' })
  })

  it('refuses a detail view whose base view is on another sheet', () => {
    expect(projectionParent(docWithTwoSheets(), 'd1', 's2'))
      .toEqual({ ok: false, message: BASE_VIEW_ON_OTHER_SHEET })
  })

  it('refuses a view with no base view at the root', () => {
    const doc = docWithTwoSheets()
    doc.features.push({ id: 'p9', kind: 'projected_view', projected_view: { parent: '@gone', from: 'left', offset: 60 } })
    expect(projectionParent(doc, 'p9', 's1')).toEqual({ ok: false, message: NO_BASE_VIEW_TO_PROJECT })
    expect(projectionParent(doc, 'n1', 's1')).toEqual({ ok: false, message: NO_BASE_VIEW_TO_PROJECT })
  })
})

describe('groupsForSheet', () => {
  const groups = [
    { key: 'sheet:s1', rev: '1' },
    { key: 'view:v1', rev: '1' },
    { key: 'annotations:v1', rev: '1' },
    { key: 'dimensions:v1', rev: '1' },
    { key: 'view:p1', rev: '1' },
    { key: 'annotations:p1', rev: '1' },
    { key: 'dimensions:p1', rev: '1' },
    { key: 'view:sec1', rev: '1' },
    { key: 'annotations:sec1', rev: '1' },
    { key: 'dimensions:sec1', rev: '1' },
    { key: 'sheet:s2', rev: '1' },
    { key: 'view:d1', rev: '1' },
    { key: 'annotations:d1', rev: '1' },
    { key: 'dimensions:d1', rev: '1' },
  ]

  it('keeps exactly the active sheet and its views groups', () => {
    const doc = docWithTwoSheets()
    expect(groupsForSheet(doc, groups, 's1').map(group => group.key)).toEqual([
      'sheet:s1',
      'view:v1',
      'annotations:v1',
      'dimensions:v1',
      'view:p1',
      'annotations:p1',
      'dimensions:p1',
      'view:sec1',
      'annotations:sec1',
      'dimensions:sec1',
    ])
    expect(groupsForSheet(doc, groups, 's2').map(group => group.key)).toEqual([
      'sheet:s2',
      'view:d1',
      'annotations:d1',
      'dimensions:d1',
    ])
  })

  it('keeps legacy generic groups out and returns nothing with no active sheet', () => {
    const doc = docWithTwoSheets()
    expect(groupsForSheet(doc, groups, null)).toEqual([])
    expect(groupsForSheet(doc, [...groups, { key: 'other', rev: '1' }], 's1')).not.toContainEqual({ key: 'other', rev: '1' })
    expect(groupsForSheet(doc, groups, 'missing')).toEqual([])
  })
})

describe('effectiveProjection', () => {
  it('is first angle unless the document says otherwise', () => {
    const doc = docWithTwoSheets()
    expect(effectiveProjection(doc)).toBe('first_angle')
    expect(effectiveProjection({ ...doc, projection: 'third_angle' })).toBe('third_angle')
  })
})

describe('featureLabel', () => {
  it('counts texts and notes separately', () => {
    const place = { attach: { sheet: '@s1' }, at: [0, 0] as [number, number], text: 'X' }
    const doc: DrawingDoc = {
      oversolved: 1,
      kind: 'drawing',
      features: [
        { id: 'n1', kind: 'note', note: { ...place, leader: { at: [5, 5] } } },
        { id: 't1', kind: 'text', text: place },
        { id: 't2', kind: 'text', text: place },
        { id: 'n2', kind: 'note', note: { ...place, leader: { at: [5, 5] } } },
      ],
    }
    expect(doc.features.map(feature => featureLabel(doc, feature))).toEqual(['Note 1', 'Text 1', 'Text 2', 'Note 2'])
  })
})
