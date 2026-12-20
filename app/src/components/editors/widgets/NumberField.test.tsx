import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { NumberFieldWidget } from './NumberField'
import type { NumberFieldDef } from './fieldTypes'
import { positive } from '@/utils/core/valueRules'

const field: NumberFieldDef = {
  type: 'number', key: 'count', label: 'Count', quantity: 'count', parse: 'int', validate: positive, min: 1,
}

const baseProps = {
  field,
  fid: 'f1',
  value: 2,
  mutationType: 'set_test_field',
}

describe('NumberFieldWidget deduced fields', () => {
  const deducedField: NumberFieldDef = {
    type: 'number', key: 'radius', label: 'Radius', quantity: 'length',
    validate: positive, deduced: () => 1.5,
  }

  it('shows the fixed deduced placeholder and the solved value beside the box', () => {
    render(
      <NumberFieldWidget
        field={deducedField}
        fid="fl1"
        value={undefined}
        mutationType="set_test_field"
        onMutation={vi.fn()}
        deduced={1.5}
      />,
    )
    const input = screen.getByRole('textbox', { name: /Radius/ })
    expect(input).toHaveAttribute('placeholder', 'deduced')
    expect(screen.getByText('= 1.5')).toBeInTheDocument()
  })

  it('shows the placeholder without an eval value before a solve', () => {
    render(
      <NumberFieldWidget
        field={deducedField}
        fid="fl1"
        value={undefined}
        mutationType="set_test_field"
        onMutation={vi.fn()}
      />,
    )
    expect(screen.getByRole('textbox', { name: /Radius/ })).toHaveAttribute('placeholder', 'deduced')
    expect(document.querySelector('.feature-field-eval')).toBeNull()
  })

  it('clears the stored value with one null mutation when emptied on blur', () => {
    const onMutation = vi.fn()
    render(
      <NumberFieldWidget
        field={deducedField}
        fid="fl1"
        value={2}
        mutationType="set_sheet_edge_flange_field"
        onMutation={onMutation}
        deduced={1.5}
      />,
    )
    const input = screen.getByRole('textbox', { name: /Radius/ })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    expect(onMutation).toHaveBeenCalledTimes(1)
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_sheet_edge_flange_field', featureId: 'fl1', field: 'radius', value: null,
    })
  })

  it('reverts clearing a field that has no deduced value', () => {
    const onMutation = vi.fn()
    render(<NumberFieldWidget {...baseProps} value={2} onMutation={onMutation} />)
    const input = screen.getByRole('textbox', { name: /Count/ })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    expect(onMutation).not.toHaveBeenCalled()
    expect(input).toHaveValue('2')
  })
})

describe('NumberFieldWidget wheel step', () => {
  it('steps a schema field down once, then holds at the boundary', () => {
    const onMutation = vi.fn()
    const { rerender } = render(<NumberFieldWidget {...baseProps} onMutation={onMutation} />)
    const input = screen.getByRole('textbox', { name: 'Count, pieces' }) as HTMLInputElement
    fireEvent.wheel(input, { deltaY: 100 })
    expect(onMutation).toHaveBeenCalledWith({ type: 'set_test_field', featureId: 'f1', field: 'count', value: 1 })
    // The host re-renders with the committed value (as the real editor does);
    // a second notch now reads 1 and is refused at the min.
    rerender(<NumberFieldWidget {...baseProps} value={1} onMutation={onMutation} />)
    fireEvent.wheel(input, { deltaY: 100 })
    expect(onMutation).toHaveBeenCalledTimes(1)
  })
})
