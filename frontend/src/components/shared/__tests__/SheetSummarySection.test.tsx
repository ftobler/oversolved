import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SheetSummarySection } from '@/components/shared/SheetSummarySection'
import type { SheetResult } from '@/kernel/sheet/sheetState'

function sheet(panels: number, bends: number, thickness = 2, k = 0.44): SheetResult {
  return {
    body: 'body_ex1',
    start: 'sm1',
    status: 'tracked',
    model: {
      thickness, k_factor: k, default_radius: 1, fixed_panel: 0,
      panels: Array.from({ length: panels }, () => ({})),
      bends: Array.from({ length: bends }, () => ({})),
      rips: [], forms: [], tolerance: 1e-5,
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

describe('the sheet model summary', () => {
  it('lists the panel count, bend count, thickness and K', () => {
    render(<SheetSummarySection sheet={sheet(2, 1)} />)
    expect(screen.getByRole('region', { name: 'Sheet model summary' })).toBeInTheDocument()
    for (const [label, value] of [
      ['Panels', '2'], ['Bends', '1'], ['Thickness', '2.00 mm'], ['K-factor', '0.44'],
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument()
      expect(screen.getByText(value)).toBeInTheDocument()
    }
  })

  it('follows the document length unit', () => {
    render(<SheetSummarySection sheet={sheet(1, 0, 0.1, 0.5)} lengthUnit="inch" />)
    expect(screen.getByText('0.10 in')).toBeInTheDocument()
    expect(screen.getByText('0.50')).toBeInTheDocument()
  })

  it('shows why the flat view stayed folded when a refusal is published', () => {
    render(<SheetSummarySection sheet={sheet(1, 0)} refusal="the body is not a sheet" />)
    expect(screen.getByRole('status')).toHaveTextContent('Flat view: the body is not a sheet')
  })

  it('shows no refusal line when the flat view built', () => {
    render(<SheetSummarySection sheet={sheet(1, 0)} />)
    expect(screen.queryByRole('status')).toBeNull()
  })
})
