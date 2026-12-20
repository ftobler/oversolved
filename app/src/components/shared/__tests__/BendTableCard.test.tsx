// The sheet card: the model facts and flat facts in one key/value list, the
// bend table below it, the flat refusal once as a warning line, and the same
// rows as tab separated text on Copy.

import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { BendTableCard } from '@/components/shared/BendTableCard'
import { bendTableTsv } from '@/components/shared/bendTable'
import type { SheetResult } from '@/kernel/sheet/sheetState'

const writeText = vi.fn()

function sheet(): SheetResult {
  return {
    body: 'b1',
    start: 'sm1',
    status: 'tracked',
    seed: {
      fixed_face: null, k: 0.44, thickness: 2, default_radius: null,
      rips: [], previous: { panels: [], bends: [] },
    },
    model: {
      thickness: 2,
      k_factor: 0.44,
      panels: [{}, {}],
      bends: [{ direction: 'up' }],
      forms: [{ kind: 'closed' }],
    },
    flat: {
      bbox: [[0, 0], [40, 30]],
      area: 1166.52,
      bend_table: [
        {
          bend: 0,
          angle_deg: 90,
          inner_radius: 2,
          direction: 'up',
          k: 0.44,
          ba: 3.02,
          bend_deduction: 4.98,
          outer_setback: 4,
        },
      ],
      forms: [{ form: 0, footprint: [], centre: [10, 10] }],
    },
  } as unknown as SheetResult
}

beforeEach(() => {
  writeText.mockReset()
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
})

describe('BendTableCard', () => {
  it('shows the sheet facts and flat size and area in one card', () => {
    render(<BendTableCard sheet={sheet()} />)
    const card = screen.getByRole('region', { name: 'Sheet' })
    expect(within(card).getByText('Sheet')).toBeInTheDocument()
    const facts = card.querySelector('.feature-sheet-facts') as HTMLElement
    for (const [label, value] of [
      ['Panels', '2'],
      ['Bends', '1'],
      ['Thickness', '2.00 mm'],
      ['K-factor', '0.44'],
      ['Flat size', '40.00 x 30.00 mm'],
      ['Flat area', '1166.52 mm²'],
    ]) {
      expect(within(facts).getByText(label), label).toBeInTheDocument()
      expect(within(facts).getByText(value), value).toBeInTheDocument()
    }
    expect(within(card).getByText('Bend 1').closest('tr')).not.toBeNull()
  })

  it('renders one row per bend with angle, radius, up/down, BA, BD and OSSB', () => {
    render(<BendTableCard sheet={sheet()} />)
    const row = screen.getByText('Bend 1').closest('tr')!
    expect(row).toHaveTextContent('90.0°')
    expect(row).toHaveTextContent('2.00')
    expect(row).toHaveTextContent('Up')
    expect(row).toHaveTextContent('3.02')
    expect(row).toHaveTextContent('4.98')
    expect(row).toHaveTextContent('4.00')
  })

  it('shows K only in the summary, never as a per-row column', () => {
    render(<BendTableCard sheet={sheet()} />)
    const headers = screen.getAllByRole('columnheader').map(cell => cell.textContent)
    expect(headers).not.toContain('K')
    const row = screen.getByText('Bend 1').closest('tr')!
    expect(row).not.toHaveTextContent('0.44')
  })

  it('renders forms as rows', () => {
    render(<BendTableCard sheet={sheet()} />)
    const row = screen.getByText('Form 1').closest('tr')!
    expect(row).toHaveAttribute('data-row-kind', 'form')
    expect(row).toHaveTextContent('Closed')
  })

  it('uses the document unit in the headers and the values', () => {
    render(<BendTableCard sheet={sheet()} lengthUnit="inch" />)
    expect(screen.getByText('R (in)')).toHaveAttribute('title', 'Inner radius')
    expect(screen.getByText('2.00 in')).toBeInTheDocument()
    expect(screen.getByText('40.00 x 30.00 in')).toBeInTheDocument()
  })

  it('shows the flat as not requested yet when there is no model', () => {
    const noModel = sheet()
    noModel.model = null
    noModel.flat = null
    noModel.seed.thickness = null
    render(<BendTableCard sheet={noModel} />)
    expect(screen.getByText('Flat')).toBeInTheDocument()
    expect(screen.getByText('not requested yet')).toBeInTheDocument()
    expect(screen.getByText('deduced')).toBeInTheDocument()
    expect(screen.queryByText('Panels')).toBeNull()
  })

  it('renders the flat refusal once as a warning status message', () => {
    render(<BendTableCard sheet={sheet()} refusal="the body is not a sheet" />)
    const card = screen.getByRole('region', { name: 'Sheet' })
    expect((card.textContent!.match(/Flat view/g) ?? []).length).toBe(1)
    const status = within(card).getByRole('status')
    expect(status).toHaveTextContent('Flat view: the body is not a sheet')
    expect(status.classList.contains('status-message--warning')).toBe(true)
  })

  it('shows no refusal line when the flat view built', () => {
    render(<BendTableCard sheet={sheet()} />)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('copies the rows as TSV from the Copy table button', () => {
    render(<BendTableCard sheet={sheet()} />)
    const button = screen.getByRole('button', { name: 'Copy table' })
    expect(button).toHaveAttribute('title', 'Copy as TSV')
    fireEvent.click(button)
    expect(writeText).toHaveBeenCalledTimes(1)
    const text = writeText.mock.calls[0][0] as string
    expect(text).toBe(bendTableTsv(sheet()))
    expect(text.split('\n')).toHaveLength(3)
    expect(text.split('\n')[0]).toBe(
      'Type\tAngle\tInner radius (mm)\tDirection\tBA (mm)\tBD (mm)\tOSSB (mm)',
    )
    expect(text.split('\n')[1]).toBe('Bend 1\t90.0°\t2.00\tUp\t3.02\t4.98\t4.00')
    expect(text.split('\n')[2]).toBe('Form 1\t-\t-\tClosed\t-\t-\t-')
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument()
  })

  it('renders a hem row with no setback as a dash', () => {
    const hem = sheet()
    hem.flat!.bend_table[0].bend_deduction = null
    hem.flat!.bend_table[0].outer_setback = null
    expect(bendTableTsv(hem).split('\n')[1]).toContain('\t-\t-')
  })
})
