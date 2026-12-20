import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ExpressionInput } from './ExpressionInput'
import { validateNumberFieldValue } from './numberFieldValidate'
import { positive } from '@/utils/core/valueRules'
import type { NumberFieldDef } from './fieldTypes'

function nfField(over: Partial<NumberFieldDef> = {}): NumberFieldDef {
  return { type: 'number', key: 'k', label: 'L', quantity: 'none', ...over }
}

function renderInput(props: Partial<React.ComponentProps<typeof ExpressionInput>> = {}) {
  const onChange = vi.fn()
  const { rerender, unmount } = render(<ExpressionInput value={10} onChange={onChange} ariaLabel="Field" {...props} />)
  const input = screen.getByRole('textbox', { name: 'Field' }) as HTMLInputElement
  return { input, onChange, rerender, unmount }
}

describe('ExpressionInput', () => {
  it('mounts a number value as its string representation', () => {
    const { input } = renderInput({ value: 42 })
    expect(input.value).toBe('42')
  })

  it('mounts a string value as-is', () => {
    const { input } = renderInput({ value: '50+25' })
    expect(input.value).toBe('50+25')
  })

  it('shows the raw expression while editing', () => {
    const { input } = renderInput()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '50+25' } })
    expect(input.value).toBe('50+25')
  })

  it('commits a plain number as a number on blur', () => {
    const { input, onChange } = renderInput()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '30' } })
    fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledWith(30)
  })

  it('commits an expression as the raw string on blur', () => {
    const { input, onChange } = renderInput()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '50+25' } })
    fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledWith('50+25')
  })

  it('shows the evaluated result hint for a valid expression', () => {
    const { input } = renderInput()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '50+25' } })
    expect(screen.getByText('= 75')).toBeInTheDocument()
  })

  it('commits on Enter', () => {
    const { input, onChange } = renderInput()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '6*7' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledWith('6*7')
  })

  it('reverts to the external value on Escape without committing', () => {
    const { input, onChange } = renderInput({ value: 10 })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '999' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('10')
    fireEvent.blur(input)
    expect(onChange).not.toHaveBeenCalled()
    expect(input.value).toBe('10')
  })

  it('marks an invalid expression with the error class and does not commit', () => {
    const { input, onChange } = renderInput()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '2+/' } })
    expect(input.className).toContain('feature-field-input--error')
    fireEvent.blur(input)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('rejects a value failing the validate rule', () => {
    const { input, onChange } = renderInput({ value: 10, validate: positive })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '-5' } })
    fireEvent.blur(input)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('names why a value is refused on hover and in its accessible description, border only', () => {
    // An unparsable expression and a value outside the rule used to share
    // one red border; the title and description tell them apart without a line.
    const { input } = renderInput({ value: 10, validate: positive })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '2+/' } })
    expect(input.className).toContain('feature-field-input--error')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input.title).toBe('Value refused: cannot evaluate "2+/"')
    expect(input).toHaveAttribute('aria-description', 'Value refused: cannot evaluate "2+/"')
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.change(input, { target: { value: '0' } })
    expect(input.className).toContain('feature-field-input--error')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input.title).toBe('Value refused: must be greater than 0')
    expect(input).toHaveAttribute('aria-description', 'Value refused: must be greater than 0')
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.change(input, { target: { value: '5' } })
    expect(input.className).not.toContain('feature-field-input--error')
    expect(input).toHaveAttribute('aria-invalid', 'false')
    expect(input).not.toHaveAttribute('title')
    expect(input).not.toHaveAttribute('aria-description')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('does not add a refusal line mid-typing', () => {
    const { input } = renderInput()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '10*' } })
    expect(input.className).toContain('feature-field-input--error')
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.change(input, { target: { value: '10*2' } })
    expect(input.className).not.toContain('feature-field-input--error')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('marks a stored value that no longer evaluates with the same border and hover wording', () => {
    // A deleted variable or an imported doc: the user refused nothing, but the
    // box carries the same red border and reason on hover and description.
    const { input } = renderInput({ value: 'gone*2' })
    expect(input.className).toContain('feature-field-input--error')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input.title).toBe('Value refused: cannot evaluate "gone*2"')
    expect(input).toHaveAttribute('aria-description', 'Value refused: cannot evaluate "gone*2"')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('keeps the plain sentence when the host provides no variable scope', () => {
    // No context is not the same as an empty context: a host without a document
    // log cannot claim which variables are defined above anything.
    const { input, onChange } = renderInput({ value: 10 })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'width' } })
    expect(input.title).toBe('Value refused: cannot evaluate "width"')
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.blur(input)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('shows no refusal for an empty box and reverts it on blur', () => {
    const { input, onChange } = renderInput({ value: 10 })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '' } })
    expect(input.className).not.toContain('feature-field-input--error')
    expect(input).toHaveAttribute('aria-invalid', 'false')
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.blur(input)
    expect(onChange).not.toHaveBeenCalled()
    expect(input.value).toBe('10')
  })

  it('keeps a refused draft through blur, and commits once it becomes valid', () => {
    const { input, onChange, rerender } = renderInput({ value: 10 })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '10*' } })
    fireEvent.blur(input)
    expect(onChange).not.toHaveBeenCalled()
    expect(input.value).toBe('10*')
    expect(input.className).toContain('feature-field-input--error')

    fireEvent.focus(input)
    expect(input.value).toBe('10*')
    fireEvent.change(input, { target: { value: '10*2' } })
    fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledWith('10*2')
    expect(input.className).not.toContain('feature-field-input--error')
    expect(screen.queryByRole('status')).toBeNull()
    rerender(<ExpressionInput value="10*2" onChange={onChange} ariaLabel="Field" />)
    expect(input.value).toBe('10*2')
  })

  it('keeps a valid in-progress draft when the external value changes mid-edit', () => {
    const { input, onChange, rerender } = renderInput({ value: 10 })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '7' } })
    rerender(<ExpressionInput value={99} onChange={onChange} ariaLabel="Field" />)
    expect(input.value).toBe('7')
  })

  it('drops a held refused draft when the external value changes', () => {
    const { input, onChange, rerender } = renderInput({ value: 10 })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '10*' } })
    fireEvent.blur(input)
    expect(input.value).toBe('10*')
    expect(input.className).toContain('feature-field-input--error')

    rerender(<ExpressionInput value={25} onChange={onChange} ariaLabel="Field" />)
    expect(input.value).toBe('25')
    expect(input.className).not.toContain('feature-field-input--error')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('reverts a refused draft to the stored value on Escape', () => {
    const { input, onChange } = renderInput({ value: 10 })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '10*' } })
    expect(input.className).toContain('feature-field-input--error')
    fireEvent.keyDown(input, { key: 'Escape' })
    fireEvent.blur(input)
    expect(onChange).not.toHaveBeenCalled()
    expect(input.value).toBe('10')
    expect(input.className).not.toContain('feature-field-input--error')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('resolves a variable from context', () => {
    const { input, onChange } = renderInput({ value: 10, context: { width: 5 } })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'width*2' } })
    expect(screen.getByText('= 10')).toBeInTheDocument()
    fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledWith('width*2')
  })

  it('shows the value of an expression over the scope and commits the string', () => {
    const { input, onChange } = renderInput({ value: 10, context: { width: 40 } })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'width/2' } })
    expect(screen.getByText('= 20')).toBeInTheDocument()
    fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledWith('width/2')
  })

  it('names an unknown name and the ones the field can use', () => {
    const { input, onChange } = renderInput({ value: 10, context: { width: 40, height: 5 } })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'width/2 + depth' } })
    expect(input.title).toBe(
      'Value refused: unknown name "depth"; defined above this feature: width, height',
    )
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.blur(input)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('names a forward reference as defined below this feature', () => {
    const { input, onChange } = renderInput({
      value: 10, context: { width: 40 }, laterVariables: { depth: 4 },
    })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'depth*2' } })
    expect(input.title).toBe(
      'Value refused: name "depth" is defined below this feature; move it above this one',
    )
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.blur(input)
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('ExpressionInput deduced values', () => {
  it('shows the deduced value in the eval slot when empty', () => {
    const { input } = renderInput({ value: '', emptyValue: 1.5 })
    expect(input.value).toBe('')
    expect(screen.getByText('= 1.5')).toBeInTheDocument()
  })

  it('shows no eval slot for an empty box with no deduced value', () => {
    renderInput({ value: '' })
    expect(document.querySelector('.feature-field-eval')).toBeNull()
  })

  it('shows a typed expression result with or without a deduced value', () => {
    const withDeduced = renderInput({ value: '', emptyValue: 1.5 })
    fireEvent.focus(withDeduced.input)
    fireEvent.change(withDeduced.input, { target: { value: '1+1' } })
    expect(screen.getByText('= 2')).toBeInTheDocument()
    expect(screen.queryByText('= 1.5')).toBeNull()
    withDeduced.unmount()
    const plain = renderInput({ value: '' })
    fireEvent.focus(plain.input)
    fireEvent.change(plain.input, { target: { value: '1+1' } })
    expect(screen.getByText('= 2')).toBeInTheDocument()
  })

  it('shows no eval slot for a plain typed number', () => {
    const { input } = renderInput({ value: '' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '3' } })
    expect(document.querySelector('.feature-field-eval')).toBeNull()
  })

  it('clears a deduced field on blur when it was emptied', () => {
    const { input, onChange } = renderInput({ value: 2, deduced: true, emptyValue: 1.5 })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(null)
  })

  it('does not emit a clear when a deduced field was already empty', () => {
    const { input, onChange } = renderInput({ value: '', deduced: true, emptyValue: 1.5 })
    fireEvent.focus(input)
    fireEvent.blur(input)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('reverts a required field cleared to empty without emitting', () => {
    const { input, onChange } = renderInput({ value: 10 })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    expect(onChange).not.toHaveBeenCalled()
    expect(input.value).toBe('10')
  })

  it('reverts a deduced or required draft on Escape without emitting', () => {
    for (const props of [{ deduced: true, emptyValue: 1.5, value: 2 }, { value: 10 }]) {
      const { input, onChange, unmount } = renderInput(props)
      fireEvent.focus(input)
      fireEvent.change(input, { target: { value: '' } })
      fireEvent.keyDown(input, { key: 'Escape' })
      fireEvent.blur(input)
      expect(onChange).not.toHaveBeenCalled()
      expect(input.value).toBe(String(props.value))
      unmount()
    }
  })
})

describe('ExpressionInput wheel step', () => {
  it('wheel up over an unfocused field commits value plus one', () => {
    const { input, onChange } = renderInput({ value: 10 })
    fireEvent.wheel(input, { deltaY: -100 })
    expect(onChange).toHaveBeenCalledWith(11)
  })

  it('wheel down over an unfocused field commits value minus one', () => {
    const { input, onChange } = renderInput({ value: 10 })
    fireEvent.wheel(input, { deltaY: 100 })
    expect(onChange).toHaveBeenCalledWith(9)
  })

  it('steps by one regardless of the current magnitude', () => {
    const { input, onChange } = renderInput({ value: 1000 })
    fireEvent.wheel(input, { deltaY: -100 })
    expect(onChange).toHaveBeenCalledWith(1001)
  })

  it('steps by one regardless of decimals', () => {
    const { input, onChange } = renderInput({ value: 2.5 })
    fireEvent.wheel(input, { deltaY: -100 })
    expect(onChange).toHaveBeenCalledWith(3.5)
  })

  it('ignores the wheel delta magnitude', () => {
    const { input, onChange } = renderInput({ value: 10 })
    fireEvent.wheel(input, { deltaY: -1 })
    expect(onChange).toHaveBeenCalledWith(11)
    onChange.mockClear()
    fireEvent.wheel(input, { deltaY: -400 })
    expect(onChange).toHaveBeenCalledWith(11)
  })

  it('ten notches produce ten single steps, not an accelerating one', () => {
    let v = 0
    const { input, onChange, rerender } = renderInput({ value: v })
    for (let i = 0; i < 10; i++) {
      fireEvent.wheel(input, { deltaY: -100 })
      v += 1
      rerender(<ExpressionInput value={v} onChange={onChange} ariaLabel="Field" />)
    }
    expect(onChange.mock.calls.map(c => c[0])).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  it('calls preventDefault so the panel does not scroll', () => {
    const { input } = renderInput({ value: 10 })
    const ev = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true })
    input.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
  })

  it('does not preventDefault over an expression field', () => {
    const { input, onChange } = renderInput({ value: 'width*2' })
    const ev = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true })
    input.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('does not preventDefault over an empty field', () => {
    const { input, onChange } = renderInput({ value: 10 })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '' } })
    const ev = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true })
    input.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(false)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('refuses a step that fails validate and holds at the boundary', () => {
    const { input, onChange } = renderInput({ value: 1, validate: positive })
    fireEvent.wheel(input, { deltaY: 100 })
    expect(onChange).not.toHaveBeenCalled()
    expect(input.value).toBe('1')
  })

  it('does not step a held refused draft', () => {
    const { input, onChange } = renderInput({ value: 10 })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '10*' } })
    fireEvent.blur(input)
    fireEvent.wheel(input, { deltaY: -100 })
    expect(onChange).not.toHaveBeenCalled()
    expect(input.value).toBe('10*')
    expect(input.className).toContain('feature-field-input--error')
  })

  it('still preventDefaults a refused step at the boundary', () => {
    const { input } = renderInput({ value: 1, validate: positive })
    const ev = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true })
    input.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
  })

  it('refuses a step below a declared min', () => {
    const { input, onChange } = renderInput({ value: 1, validate: (v) => validateNumberFieldValue(nfField({ min: 1 }), v) })
    fireEvent.wheel(input, { deltaY: 100 })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('refuses a fractional result on an int field', () => {
    const { input, onChange } = renderInput({ value: 2.5, validate: (v) => validateNumberFieldValue(nfField({ parse: 'int' }), v) })
    fireEvent.wheel(input, { deltaY: -100 })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('does not create a draft when stepping an idle field', () => {
    const { input, onChange, rerender } = renderInput({ value: 10 })
    fireEvent.wheel(input, { deltaY: -100 })
    expect(onChange).toHaveBeenCalledWith(11)
    rerender(<ExpressionInput value={99} onChange={onChange} ariaLabel="Field" />)
    expect(input.value).toBe('99')
  })

  it('keeps an open draft in sync when stepping a focused field', () => {
    const { input, onChange } = renderInput({ value: 10 })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '7' } })
    fireEvent.wheel(input, { deltaY: -100 })
    expect(onChange).toHaveBeenCalledWith(8)
    expect(input.value).toBe('8')
  })

  it('steps a focused decimal field without float noise in the draft or commit', () => {
    const { input, onChange } = renderInput({ value: 6.3 })
    fireEvent.focus(input)
    fireEvent.wheel(input, { deltaY: -100 })
    expect(onChange).toHaveBeenCalledWith(7.3)
    expect(input.value).toBe('7.3')
  })

  it('does not clobber an in-progress edit arriving from outside', () => {
    const { input, onChange, rerender } = renderInput({ value: 10 })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '7' } })
    fireEvent.wheel(input, { deltaY: -100 })
    expect(onChange).toHaveBeenCalledWith(8)
    rerender(<ExpressionInput value={555} onChange={vi.fn()} ariaLabel="Field" />)
    expect(input.value).toBe('8')
  })

  it('does not step a disabled field', () => {
    const { input, onChange } = renderInput({ value: 10, disabled: true })
    const ev = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true })
    input.dispatchEvent(ev)
    expect(onChange).not.toHaveBeenCalled()
    expect(ev.defaultPrevented).toBe(false)
  })

  it('removes its listener on unmount', () => {
    const { input, onChange, unmount } = renderInput({ value: 10 })
    unmount()
    const ev = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true })
    input.dispatchEvent(ev)
    expect(onChange).not.toHaveBeenCalled()
  })
})
