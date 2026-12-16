import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { TextFieldWidget } from './TextField'
import type { TextFieldDef } from './fieldTypes'

const field: TextFieldDef = { type: 'text', key: 'name', label: 'Name' }

function renderWidget(props: Partial<React.ComponentProps<typeof TextFieldWidget>> = {}) {
  const onMutation = vi.fn()
  const { rerender } = render(
    <TextFieldWidget field={field} value="A" fid="f1" onMutation={onMutation} mutationType="set_test_field" {...props} />,
  )
  const input = screen.getByRole('textbox') as HTMLInputElement
  return { input, onMutation, rerender }
}

describe('TextFieldWidget', () => {
  it('mounts the external value', () => {
    const { input } = renderWidget({ value: 'A' })
    expect(input.value).toBe('A')
  })

  it('resyncs to an external value change while idle (e.g. undo/redo)', () => {
    const { input, rerender } = renderWidget({ value: 'A' })
    rerender(
      <TextFieldWidget field={field} value="B" fid="f1" onMutation={vi.fn()} mutationType="set_test_field" />,
    )
    expect(input.value).toBe('B')
  })

  it('does not clobber an in-progress edit when an external value change arrives mid-edit', () => {
    const { input, rerender } = renderWidget({ value: 'A' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'typing...' } })
    rerender(
      <TextFieldWidget field={field} value="B" fid="f1" onMutation={vi.fn()} mutationType="set_test_field" />,
    )
    expect(input.value).toBe('typing...')
  })

  it('commits the typed value on blur', () => {
    const { input, onMutation } = renderWidget({ value: 'A' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'B' } })
    fireEvent.blur(input)
    expect(onMutation).toHaveBeenCalledWith({ type: 'set_test_field', featureId: 'f1', field: 'name', value: 'B' })
  })

  it('commits on Enter', () => {
    const { input, onMutation } = renderWidget({ value: 'A' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'B' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.blur(input)
    expect(onMutation).toHaveBeenCalledWith({ type: 'set_test_field', featureId: 'f1', field: 'name', value: 'B' })
  })

  it('keeps a refused draft through blur and commits once it becomes valid', () => {
    const strict: TextFieldDef = { ...field, validate: (v) => (v === 'A' ? null : 'must be A') }
    const { input, onMutation, rerender } = renderWidget({ value: 'A', field: strict })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'nope' } })
    fireEvent.blur(input)
    expect(onMutation).not.toHaveBeenCalled()
    expect(input.value).toBe('nope')
    expect(input.className).toContain('feature-field-input--error')

    fireEvent.focus(input)
    expect(input.value).toBe('nope')
    fireEvent.change(input, { target: { value: 'A' } })
    fireEvent.blur(input)
    expect(onMutation).toHaveBeenCalledWith({ type: 'set_test_field', featureId: 'f1', field: 'name', value: 'A' })
    expect(input.className).not.toContain('feature-field-input--error')
    expect(screen.queryByRole('status')).toBeNull()
    rerender(
      <TextFieldWidget field={strict} value="A" fid="f1" onMutation={onMutation} mutationType="set_test_field" />,
    )
    expect(input.value).toBe('A')
  })

  it('drops a held refused draft when the external value changes', () => {
    const strict: TextFieldDef = { ...field, validate: (v) => (v === 'A' ? null : 'must be A') }
    const { input, onMutation, rerender } = renderWidget({ value: 'A', field: strict })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'nope' } })
    fireEvent.blur(input)
    expect(input.value).toBe('nope')
    expect(input.className).toContain('feature-field-input--error')

    rerender(
      <TextFieldWidget field={strict} value="B" fid="f1" onMutation={onMutation} mutationType="set_test_field" />,
    )
    expect(input.value).toBe('B')
    expect(input.className).not.toContain('feature-field-input--error')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('reverts a refused draft to the external value on Escape', () => {
    const strict: TextFieldDef = { ...field, validate: (v) => (v === 'A' ? null : 'must be A') }
    const { input, onMutation } = renderWidget({ value: 'A', field: strict })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'nope' } })
    expect(input.className).toContain('feature-field-input--error')
    fireEvent.keyDown(input, { key: 'Escape' })
    fireEvent.blur(input)
    expect(onMutation).not.toHaveBeenCalled()
    expect(input.value).toBe('A')
    expect(input.className).not.toContain('feature-field-input--error')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('reverts a valid draft on Escape without committing', () => {
    const { input, onMutation } = renderWidget({ value: 'A' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'B' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    fireEvent.blur(input)
    expect(onMutation).not.toHaveBeenCalled()
    expect(input.value).toBe('A')
  })

  it('commits an accepted empty value on blur', () => {
    const { input, onMutation } = renderWidget({ value: 'A' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    expect(onMutation).toHaveBeenCalledWith({ type: 'set_test_field', featureId: 'f1', field: 'name', value: '' })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('reverts an unreadable empty box on blur without committing', () => {
    const strict: TextFieldDef = { ...field, parse: (s) => (s === '' ? null : s) }
    const { input, onMutation } = renderWidget({ value: 'A', field: strict })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '' } })
    expect(input.className).toContain('feature-field-input--error')
    fireEvent.blur(input)
    expect(onMutation).not.toHaveBeenCalled()
    expect(input.value).toBe('A')
    expect(input.className).not.toContain('feature-field-input--error')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('names why a value is refused on hover and in its accessible description, border only', () => {
    const strict: TextFieldDef = { ...field, parse: (s) => (s === '' ? null : s), validate: (v) => (v === 'A' ? null : 'must be A') }
    const { input } = renderWidget({ value: 'A', field: strict })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'nope' } })
    expect(input.className).toContain('feature-field-input--error')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input.title).toBe('Value refused: must be A')
    expect(input).toHaveAttribute('aria-description', 'Value refused: must be A')
    expect(screen.queryByRole('status')).toBeNull()

    fireEvent.change(input, { target: { value: '' } })
    expect(input.className).toContain('feature-field-input--error')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input.title).toBe('Value refused: cannot be read')
    expect(input).toHaveAttribute('aria-description', 'Value refused: cannot be read')
    expect(screen.queryByRole('status')).toBeNull()

    fireEvent.change(input, { target: { value: 'A' } })
    expect(input.className).not.toContain('feature-field-input--error')
    expect(input).toHaveAttribute('aria-invalid', 'false')
    expect(input).not.toHaveAttribute('title')
    expect(input).not.toHaveAttribute('aria-description')
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.blur(input)
    expect(input.value).toBe('A')
  })

  it('keeps the field title when there is no refusal', () => {
    const titled: TextFieldDef = { ...field, title: 'free text' }
    const { input } = renderWidget({ value: 'A', field: titled })
    expect(input.title).toBe('free text')
    expect(input).toHaveAttribute('aria-invalid', 'false')
    expect(input).not.toHaveAttribute('aria-description')
  })
})
