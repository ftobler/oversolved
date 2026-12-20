// A part whose body is present in the current build's sheets map shows the
// sheet metal icon, matching the Convert feature row; a body absent from the
// map (such as before Convert on rollback) draws the part icon.

import { describe, it, expect, beforeEach } from 'vitest'
import { act } from '@testing-library/react'
import type { PartResult } from '@/types/cad'
import type { SheetResult } from '@/kernel/sheet/sheetState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { iconMaskSrc } from '@/components/shared/iconMask'
import featurePartIcon from '@/assets/icons/feature-part.svg'
import featureSheetMetalIcon from '@/assets/icons/feature-sheet-metal.svg'
import { renderSidebar, resetStores } from './sidebarTestHarness'

function sheet(status: SheetResult['status'] = 'tracked'): SheetResult {
  return {
    body: 'body_ex1',
    start: 'sm1',
    status,
    seed: {
      fixed_face: null, k: 0.44, thickness: 2, default_radius: null,
      rips: [], bend_k: [], previous: { panels: [], bends: [] },
    },
    model: {
      thickness: 2, k_factor: 0.44, panels: [{}, {}], bends: [{}, {}],
      forms: [], default_radius: 1, fixed_panel: 0, rips: [], tolerance: 1e-5,
    },
    flat: {
      outer: [], holes: [], bend_lines: [], forms: [], bend_table: [],
      fixed_frame: { rot: [1, 0, 0, 0, 1, 0, 0, 0, 1], trans: [0, 0, 0] },
      area: 0, bbox: [[0, 0], [0, 0]], min_web: 0,
    },
    roles: { face_roles: [], edge_roles: [] },
    notes: [], face_uuids: [], edge_uuids: [],
  } as unknown as SheetResult
}

const part: PartResult = { id: 'body_ex1', created_by: 'ex1', modified_by: [] }

function seed(sheets: Record<string, SheetResult>) {
  usePartEditorStore.setState({
    parts: { body_ex1: part },
    visibleParts: new Set(['body_ex1']),
    partLabels: { body_ex1: 'Sheet Part' },
    sheets,
  })
}

function rowIcon(container: HTMLElement): string | null {
  const icon = container.querySelector('.part-item .part-icon')
  return iconMaskSrc(icon)
}

beforeEach(() => {
  resetStores()
})

describe('PartsList sheet metal icon', () => {
  it('draws the sheet metal icon for a body in the sheets map', () => {
    seed({ body_ex1: sheet() })
    const { container } = renderSidebar()

    expect(rowIcon(container)).toBe(featureSheetMetalIcon)
  })

  it('draws the part icon for a body absent from the sheets map', () => {
    seed({})
    const { container } = renderSidebar()

    expect(rowIcon(container)).toBe(featurePartIcon)
  })

  it('keys on map presence, so an ended sheet entry still shows the sheet icon', () => {
    seed({ body_ex1: sheet('ended_final') })
    const { container } = renderSidebar()

    expect(rowIcon(container)).toBe(featureSheetMetalIcon)
  })

  it('switches the same row when the sheets map changes on rollback', () => {
    seed({ body_ex1: sheet() })
    const { container } = renderSidebar()
    expect(rowIcon(container)).toBe(featureSheetMetalIcon)

    act(() => { usePartEditorStore.setState({ sheets: {} }) })
    expect(rowIcon(container)).toBe(featurePartIcon)

    act(() => { usePartEditorStore.setState({ sheets: { body_ex1: sheet() } }) })
    expect(rowIcon(container)).toBe(featureSheetMetalIcon)
  })
})
