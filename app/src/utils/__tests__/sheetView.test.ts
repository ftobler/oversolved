// The pure sheet-view selection table, without the viewport: which bodies draw
// folded, which draw flat, and that a flat view with no mesh yet keeps the
// folded body instead of blanking it.

import { describe, expect, it } from 'vitest'
import {
  NO_SHEET_TO_TOGGLE,
  SEVERAL_SHEETS_TO_TOGGLE,
  partsWithFlatSwap,
  sheetTargetFor,
  sheetToggleTarget,
  sheetViewOf,
} from '@/utils/sheetView'
import type { SheetViewEntry } from '@/utils/sheetView'
import type { PartRenderItem } from '@/utils/partRender'
import type { FlatMeshPayload } from '@/kernel/sheet/flatMesh'

describe('sheetTargetFor', () => {
  const sheets = {
    body_ex1: { start: 'sm1', status: 'tracked' as const },
    body_other: { start: 'sm2', status: 'ended_frozen' as const },
  }

  it('names the sheet the open feature backs', () => {
    expect(sheetTargetFor(sheets, 'sm2', null)).toEqual({ partId: 'body_other', start: 'sm2' })
  })

  it('falls back to the one selected tracked body', () => {
    expect(sheetTargetFor(sheets, null, 'body_ex1')).toEqual({ partId: 'body_ex1', start: 'sm1' })
  })

  it('prefers the open feature over the selection', () => {
    expect(sheetTargetFor(sheets, 'sm1', 'body_other')).toEqual({ partId: 'body_ex1', start: 'sm1' })
  })

  it('is no target for an open non-sheet feature, an untracked body or no selection', () => {
    expect(sheetTargetFor(sheets, 'ex1', null)).toBeUndefined()
    expect(sheetTargetFor(sheets, null, 'body_plain')).toBeUndefined()
    expect(sheetTargetFor(sheets, null, null)).toBeUndefined()
  })

  it('ignores the selection while a non-sheet feature editor is open', () => {
    // An armed flange chip mirrors its picked edge into normalSelection, whose
    // body is this tracked sheet; the card must not open under the edit card.
    expect(sheetTargetFor(sheets, 'ef1', 'body_ex1')).toBeUndefined()
  })
})

describe('sheetToggleTarget', () => {
  const one = {
    body_ex1: { start: 'sm1', status: 'tracked' as const },
  }
  const two = {
    body_ex1: { start: 'sm1', status: 'tracked' as const },
    body_other: { start: 'sm2', status: 'tracked' as const },
  }
  const ended = {
    body_old: { start: 'sm1', status: 'ended_frozen' as const },
    body_final: { start: 'sm2', status: 'ended_final' as const },
  }

  it('targets the only tracked sheet with no editor and no selection', () => {
    expect(sheetToggleTarget(one, { editingFeatureId: null, selectedPart: null }))
      .toEqual({ ok: true, partId: 'body_ex1', start: 'sm1' })
  })

  it('targets the sheet an open edge flange acts on', () => {
    expect(sheetToggleTarget(two, {
      editingFeatureId: 'ef1',
      editingFeatureKind: 'sheet_edge_flange',
      editingFeaturePartId: 'body_other',
      selectedPart: null,
    })).toEqual({ ok: true, partId: 'body_other', start: 'sm2' })
  })

  it('targets the sheet a future bend feature acts on', () => {
    expect(sheetToggleTarget(two, {
      editingFeatureId: 'bend1',
      editingFeatureKind: 'sheet_bend',
      editingFeaturePartId: 'body_ex1',
      selectedPart: null,
    })).toEqual({ ok: true, partId: 'body_ex1', start: 'sm1' })
  })

  it('targets the open Convert own sheet over the selection', () => {
    expect(sheetToggleTarget(two, {
      editingFeatureId: 'sm2',
      editingFeatureKind: 'sheet_metal_start',
      editingFeaturePartId: 'body_other',
      selectedPart: 'body_ex1',
    })).toEqual({ ok: true, partId: 'body_other', start: 'sm2' })
  })

  it('keeps the selection fallback while a non-sheet feature editor is open', () => {
    expect(sheetToggleTarget(two, {
      editingFeatureId: 'ex1',
      editingFeatureKind: 'extrude',
      editingFeaturePartId: 'body_other',
      selectedPart: 'body_ex1',
    })).toEqual({ ok: true, partId: 'body_ex1', start: 'sm1' })
  })

  it('targets the selected tracked sheet when there are several', () => {
    expect(sheetToggleTarget(two, { editingFeatureId: null, selectedPart: 'body_other' }))
      .toEqual({ ok: true, partId: 'body_other', start: 'sm2' })
  })

  it('refuses with the several-sheets reason when nothing picks one', () => {
    expect(sheetToggleTarget(two, { editingFeatureId: null, selectedPart: null }))
      .toEqual({ ok: false, reason: 'several-sheets', message: SEVERAL_SHEETS_TO_TOGGLE })
    expect(sheetToggleTarget(two, { editingFeatureId: 'ef1', editingFeatureKind: 'sheet_edge_flange', editingFeaturePartId: null, selectedPart: null }))
      .toEqual({ ok: false, reason: 'several-sheets', message: SEVERAL_SHEETS_TO_TOGGLE })
  })

  it('refuses with the no-sheet reason when the sheet is rolled back or ended', () => {
    expect(sheetToggleTarget({}, { editingFeatureId: null, selectedPart: null }))
      .toEqual({ ok: false, reason: 'no-sheet', message: NO_SHEET_TO_TOGGLE })
    expect(sheetToggleTarget(ended, { editingFeatureId: 'sm1', selectedPart: 'body_old' }))
      .toEqual({ ok: false, reason: 'no-sheet', message: NO_SHEET_TO_TOGGLE })
  })

  it('ignores ended sheets when the one tracked sheet is chosen', () => {
    expect(sheetToggleTarget({ ...ended, ...one }, { editingFeatureId: null, selectedPart: 'body_old' }))
      .toEqual({ ok: true, partId: 'body_ex1', start: 'sm1' })
  })
})

const FOLDED_START = { id: 'sm1', kind: 'sheet_metal_start' }

function featureSheet(view: string | undefined, extra: Record<string, unknown> = {}) {
  return [{ id: 'sm1', kind: 'sheet_metal_start', sheet_view: view, ...extra }]
}

const sheet: SheetViewEntry = { start: 'sm1', status: 'tracked' }
const partResults = { body_ex1: {} }

describe('sheetViewOf', () => {
  it('reads a tracked body flat when its start says flat', () => {
    expect(sheetViewOf(featureSheet('flat'), partResults, { body_ex1: sheet })).toEqual({ body_ex1: 'flat' })
  })

  it('reads a tracked body folded when its start says folded or nothing', () => {
    expect(sheetViewOf(featureSheet('folded'), partResults, { body_ex1: sheet })).toEqual({ body_ex1: 'folded' })
    expect(sheetViewOf([FOLDED_START], partResults, { body_ex1: sheet })).toEqual({ body_ex1: 'folded' })
  })

  it('is folded for a body with no sheet entry, whatever a feature says', () => {
    // Rolled back before the start, or a suppressed start: the build reports no
    // sheet for the body and the view cannot read one.
    expect(sheetViewOf(featureSheet('flat'), partResults, {})).toEqual({ body_ex1: 'folded' })
    expect(sheetViewOf([...featureSheet('flat', { suppressed: true })], partResults, {})).toEqual({ body_ex1: 'folded' })
  })

  it('is folded when the sheet names a start the feature list does not have', () => {
    expect(sheetViewOf([], partResults, { body_ex1: sheet })).toEqual({ body_ex1: 'folded' })
  })

  it('uses the start view for an ended sheet', () => {
    for (const status of ['ended_frozen', 'ended_final'] as const) {
      expect(sheetViewOf(featureSheet('flat'), partResults, { body_ex1: { start: 'sm1', status } })).toEqual({
        body_ex1: 'flat',
      })
    }
  })

  it('is folded for a body a different feature created', () => {
    const other = [{ id: 'sm1', kind: 'sheet_metal_start', sheet_view: 'flat' }]
    expect(sheetViewOf(other, { body_other: {} }, { body_ex1: sheet })).toEqual({ body_other: 'folded' })
  })

  it('does not read the view from a non-start kind', () => {
    expect(sheetViewOf([{ id: 'sm1', kind: 'extrude', sheet_view: 'flat' }], partResults, { body_ex1: sheet })).toEqual({
      body_ex1: 'folded',
    })
  })
})

function item(over: Partial<PartRenderItem> = {}): PartRenderItem {
  return {
    key: 'body_ex1',
    featureId: 'ex1',
    partId: 'body_ex1',
    mesh: {
      vertices: new Float32Array([0, 0, 0]),
      faces: new Uint32Array([0, 0, 0]),
      face_data: [{ centroid: [0, 0, 0], normal: [0, 0, 1] }],
      face_queries: ['?face;folded'],
      face_uuids: ['face-uuid'],
    },
    edges: [{ kind: 'line', start: [0, 0, 0], end: [1, 0, 0] }],
    edgeQueries: ['?edge;folded'],
    edgeCreatedBy: ['ex1'],
    visible: true,
    ...over,
  }
}

function flatMesh(over: Partial<FlatMeshPayload> = {}): FlatMeshPayload {
  return {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array(9),
    indices: new Uint32Array([0, 1, 2]),
    triangle_to_face: Int32Array.from([4]),
    edges: [{ kind: 'line', start: [0, 0, 0], end: [2, 0, 0] }],
    edge_to_index: Int32Array.from([0, -1]),
    bendLines: [],
    formMarkers: [],
    thickness: 2,
    normal: [0, 0, 1],
    ...over,
  }
}

describe('partsWithFlatSwap', () => {
  it('swaps the mesh, edges and annotation for a flat body with a mesh', () => {
    const swapped = partsWithFlatSwap([item()], { body_ex1: 'flat' }, { body_ex1: flatMesh() })
    expect(swapped).toHaveLength(1)
    expect(swapped[0].mesh.vertices).toBeInstanceOf(Float32Array)
    expect(swapped[0].mesh.faces).toEqual(new Uint32Array([0, 1, 2]))
    // The pick path reads the FOLDED queries, indexed through triangle_to_face.
    expect(swapped[0].mesh.face_queries).toEqual(['?face;folded'])
    expect(swapped[0].mesh.triangle_to_face).toEqual([4])
    expect(swapped[0].edgeQueries).toEqual(['?edge;folded', ''])
    expect(swapped[0].edgeCreatedBy).toEqual(['ex1', ''])
    expect(swapped[0].flat).toBeDefined()
  })

  it('keeps the folded body while the flat mesh is pending', () => {
    const folded = item()
    const swapped = partsWithFlatSwap([folded], { body_ex1: 'flat' }, {})
    expect(swapped[0]).toBe(folded)
  })

  it('keeps the folded body when the view is folded, even with a cached mesh', () => {
    const folded = item()
    const swapped = partsWithFlatSwap([folded], { body_ex1: 'folded' }, { body_ex1: flatMesh() })
    expect(swapped[0]).toBe(folded)
  })

  it('leaves a body with no view entry folded', () => {
    const folded = item()
    expect(partsWithFlatSwap([folded], {}, { body_ex1: flatMesh() })[0]).toBe(folded)
  })

  it('keeps visibility, colour and part identity untouched', () => {
    const source = item({ visible: false, color: '#123456' })
    const swapped = partsWithFlatSwap([source], { body_ex1: 'flat' }, { body_ex1: flatMesh() })
    expect(swapped[0]).toMatchObject({ key: 'body_ex1', partId: 'body_ex1', visible: false, color: '#123456' })
  })
})
