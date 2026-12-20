// The Rips section: the targets stay a stacked row, while Rip gap and Corner
// relief are sibling field rows so they keep the editor's label column.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { Mutation } from '@/types/cad'
import { RipsFieldWidget } from '@/components/editors/widgets/RipsField'
import type { RipsFieldDef } from '@/components/editors/widgets/fieldTypes'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { emptyTextOffenders, fieldLabelOffenders } from '@/testing/fieldBudgets'

const FIELD: RipsFieldDef = { type: 'rips', key: 'rips', label: 'Rips' }

function renderRips(
  onMutation: (mutation: Mutation) => void = vi.fn(),
  variables?: Record<string, number>,
) {
  render(
    <RipsFieldWidget
      field={FIELD}
      data={{}}
      fid="sm1"
      onMutation={onMutation}
      mutationPrefix="set_sheet_metal_start"
      features={[]}
      mutationType="set_sheet_metal_start_field"
      variables={variables}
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

  it('keeps its labels and pick placeholder within budget', () => {
    renderRips()
    expect(fieldLabelOffenders(document)).toEqual([])
    const placeholder = document.querySelector('.feature-pick-chip-empty-text')?.textContent ?? ''
    expect(placeholder).toBe('(pick bend face)')
    expect(emptyTextOffenders(document)).toEqual([])
  })

  it('shows closed-loop suggestions as an input-column inline hint with action buttons', () => {
    usePartEditorStore.setState({
      solveResults: {
        sm1: {
          hint: {
            code: 'closed_loop',
            queries: ['?f;@u|rip9', '?f;@u|rip10'],
            faces: ['?f;@u|rip9', '?f;@u|rip10'],
            edges: [],
          },
        },
      },
    })
    renderRips()
    const hint = document.querySelector('.feature-field-hint--input') as HTMLElement
    expect(hint).not.toBeNull()
    expect(hint.classList.contains('feature-field-hint--actions')).toBe(true)
    expect(hint.getAttribute('title')).toContain('Rip target 1')
    expect(hint.getAttribute('title')).toContain('Rip target 2')
    expect(hint.parentElement?.classList.contains('feature-field-row--stacked')).toBe(true)
    expect(hint.querySelector('.feature-field-hint-text')?.textContent).toBe('Suggested by the closed loop:')
    const firstButton = screen.getByRole('button', { name: 'Rip target 1' })
    expect(firstButton).toBeInTheDocument()
    expect(firstButton.classList.contains('feature-field-hint-action')).toBe(true)
    expect(screen.getByRole('button', { name: 'Rip target 2' })).toBeInTheDocument()
    expect(document.querySelector('.feature-field-hint:not(.feature-field-hint--input)')).toBeNull()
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

  it('resolves a variable expression in Rip gap', () => {
    const onMutation = renderRips(vi.fn(), { wall: 1 })
    const gap = screen.getByLabelText(/^Rip gap/)
    fireEvent.focus(gap)
    fireEvent.change(gap, { target: { value: 'wall/2' } })
    expect(screen.getByText('= 0.5')).toBeInTheDocument()
    expect(gap).toHaveAttribute('aria-invalid', 'false')
    fireEvent.blur(gap)
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_sheet_metal_start_field',
      featureId: 'sm1',
      field: 'rips',
      value: { gap: 'wall/2' },
    })
  })
})
