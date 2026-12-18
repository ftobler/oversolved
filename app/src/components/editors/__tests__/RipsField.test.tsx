// The Rips section: the targets stay a stacked row, while Rip gap and Corner
// relief are sibling field rows so they keep the editor's label column.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { Mutation } from '@/types/cad'
import { RipsFieldWidget } from '@/components/editors/widgets/RipsField'
import type { RipsFieldDef } from '@/components/editors/widgets/fieldTypes'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorState } from '@/hooks/useEditorState'

const FIELD: RipsFieldDef = { type: 'rips', key: 'rips', label: 'Rips' }

function renderRips(onMutation: (mutation: Mutation) => void = vi.fn()) {
  render(
    <RipsFieldWidget
      field={FIELD}
      data={{}}
      fid="sm1"
      onMutation={onMutation}
      mutationPrefix="set_sheet_metal_start"
      features={[]}
      mutationType="set_sheet_metal_start_field"
    />,
  )
  return onMutation
}

beforeEach(() => {
  useEditorState.setState({
    normalSelection: new Set(),
    activePickField: null,
    modeStack: [],
    chipOwnedSelection: new Set(),
  })
  usePartEditorStore.setState({ solveResults: {} })
})

describe('RipsFieldWidget', () => {
  it('keeps Rip gap and Corner relief out of the stacked Rips row as siblings', () => {
    renderRips()
    const stacked = screen.getByText('Rips').closest('.feature-field-row--stacked')!
    const gapRow = screen.getByText('Rip gap').closest('.feature-field-row')!
    const reliefRow = screen.getByText('Corner relief').closest('.feature-field-row')!

    expect(stacked.contains(gapRow)).toBe(false)
    expect(stacked.contains(reliefRow)).toBe(false)
    expect(gapRow.previousElementSibling).toBe(stacked)
    expect(reliefRow.previousElementSibling).toBe(gapRow)
  })

  it('writes the gap and relief inside the rips bag', () => {
    const onMutation = renderRips()
    const gap = screen.getByLabelText(/^Rip gap/)
    fireEvent.change(gap, { target: { value: '0.5' } })
    fireEvent.blur(gap)
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_sheet_metal_start_field',
      featureId: 'sm1',
      field: 'rips',
      value: { gap: 0.5 },
    })

    fireEvent.click(screen.getByRole('combobox', { name: 'Corner relief' }))
    fireEvent.click(screen.getByRole('option', { name: 'Square' }))
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_sheet_metal_start_field',
      featureId: 'sm1',
      field: 'rips',
      value: { relief: 'square' },
    })
  })
})
