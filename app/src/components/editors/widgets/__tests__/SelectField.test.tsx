// The feature panel's select widget: the shared SelectMenu writes the same
// mutation a native select did, through each of the three write paths a schema
// field can take.
import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { Mutation } from '@/types/cad'
import { SelectFieldWidget } from '../SelectField'
import type { SelectFieldDef } from '../fieldTypes'

const FIELD: SelectFieldDef = {
  type: 'select',
  key: 'termination',
  label: 'Termination',
  options: [
    { value: 'blind', label: 'Blind' },
    { value: 'up_to', label: 'Up to' },
  ],
}

function pick(name: string) {
  fireEvent.click(screen.getByRole('combobox', { name: 'Termination' }))
  fireEvent.click(screen.getByRole('option', { name }))
}

describe('SelectFieldWidget', () => {
  it('writes the plain field mutation', () => {
    const onMutation = vi.fn()
    render(
      <SelectFieldWidget
        fid="ex1"
        field={FIELD}
        value="blind"
        data={{}}
        mutationType="set_extrude_field"
        onMutation={onMutation}
      />,
    )
    pick('Up to')
    expect(onMutation).toHaveBeenCalledWith<[Mutation]>({
      type: 'set_extrude_field', featureId: 'ex1', field: 'termination', value: 'up_to',
    })
  })

  it('writes the field a getMutation names', () => {
    const onMutation = vi.fn()
    render(
      <SelectFieldWidget
        fid="hole1"
        field={{ ...FIELD, getMutation: option => ({ field: 'thread', value: { designation: option } }) }}
        value="blind"
        data={{}}
        mutationType="set_hole_field"
        onMutation={onMutation}
      />,
    )
    pick('Up to')
    expect(onMutation).toHaveBeenCalledWith<[Mutation]>({
      type: 'set_hole_field', featureId: 'hole1', field: 'thread', value: { designation: 'up_to' },
    })
  })

  it('writes a whole custom mutation when the field owns one', () => {
    const onMutation = vi.fn()
    const custom = { type: 'convert_view', featureId: 'cv1' } as unknown as Mutation
    render(
      <SelectFieldWidget
        fid="cv1"
        field={{ ...FIELD, mutation: () => custom }}
        value="blind"
        data={{}}
        mutationType="set_convert_field"
        onMutation={onMutation}
      />,
    )
    pick('Up to')
    expect(onMutation).toHaveBeenCalledWith(custom)
  })

  it('shows the value valueFrom reads', () => {
    render(
      <SelectFieldWidget
        fid="cv1"
        field={{ ...FIELD, valueFrom: data => data.view }}
        value="up_to"
        data={{ view: 'blind' }}
        mutationType="set_convert_field"
        onMutation={vi.fn()}
      />,
    )
    expect(screen.getByRole('combobox', { name: 'Termination' })).toHaveTextContent('Blind')
  })

  it('stays disabled when the schema hides the control', () => {
    render(
      <SelectFieldWidget
        fid="ex1"
        field={{ ...FIELD, disabled: true, hint: 'Not editable yet' }}
        value="blind"
        data={{}}
        mutationType="set_extrude_field"
        onMutation={vi.fn()}
      />,
    )
    const trigger = screen.getByRole('combobox', { name: 'Termination' })
    expect(trigger).toBeDisabled()
    expect(trigger).toHaveAttribute('data-tip', 'Not editable yet')
  })
})
