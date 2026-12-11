// The bend table card: one row per bend and one per form, the flat size and area
// at the top, and the same rows as tab separated text on Copy.

import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { BendTableCard } from '@/components/shared/BendTableCard'
import { bendTableTsv } from '@/components/shared/bendTable'
import type { SheetResult } from '@/kernel/sheet/sheetState'

const writeText = vi.fn()

function sheet(): SheetResult {
  return {
    body: 'b1',
    start: 'sm1',
    status: 'tracked',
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
  it('shows the flat size and area', () => {
    render(<BendTableCard sheet={sheet()} />)
    expect(screen.getByText('40.00 x 30.00 mm')).toBeInTheDocument()
    expect(screen.getByText('1166.52 mm²')).toBeInTheDocument()
  })

  it('renders one row per bend with angle, radius, up/down, K, BA, BD and OSSB', () => {
    render(<BendTableCard sheet={sheet()} />)
    const row = screen.getByText('Bend 1').closest('tr')!
    expect(row).toHaveTextContent('90.0°')
    expect(row).toHaveTextContent('2.00')
    expect(row).toHaveTextContent('Up')
    expect(row).toHaveTextContent('0.44')
    expect(row).toHaveTextContent('3.02')
    expect(row).toHaveTextContent('4.98')
    expect(row).toHaveTextContent('4.00')
  })

  it('renders forms as rows', () => {
    render(<BendTableCard sheet={sheet()} />)
    const row = screen.getByText('Form 1').closest('tr')!
    expect(row).toHaveAttribute('data-row-kind', 'form')
    expect(row).toHaveTextContent('Closed')
  })

  it('uses the document unit in the headers and the values', () => {
    render(<BendTableCard sheet={sheet()} lengthUnit="inch" />)
    expect(screen.getByText('Radius (in)')).toBeInTheDocument()
    expect(screen.getByText('40.00 x 30.00 in')).toBeInTheDocument()
  })

  it('copies the rows as TSV', () => {
    render(<BendTableCard sheet={sheet()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Copy TSV' }))
    expect(writeText).toHaveBeenCalledTimes(1)
    const text = writeText.mock.calls[0][0] as string
    expect(text.split('\n')).toHaveLength(3)
    expect(text.split('\n')[0]).toBe(
      'Type\tAngle\tInner radius (mm)\tDirection\tK\tBA (mm)\tBD (mm)\tOSSB (mm)',
    )
    expect(text.split('\n')[1]).toBe('Bend 1\t90.0°\t2.00\tUp\t0.44\t3.02\t4.98\t4.00')
    expect(text.split('\n')[2]).toBe('Form 1\t-\t-\tClosed\t-\t-\t-\t-')
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument()
  })

  it('renders a hem row with no setback as a dash', () => {
    const hem = sheet()
    hem.flat!.bend_table[0].bend_deduction = null
    hem.flat!.bend_table[0].outer_setback = null
    expect(bendTableTsv(hem).split('\n')[1]).toContain('\t-\t-')
  })
})
