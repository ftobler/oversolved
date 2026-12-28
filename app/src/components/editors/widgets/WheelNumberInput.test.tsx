import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { backspace, clearBox, TRAILING_POINTS, typeOver, visibleText } from '@/testing/typeNumberKeys'
import { WheelNumberInput } from './WheelNumberInput'

function renderWheel(props: Partial<React.ComponentProps<typeof WheelNumberInput>> = {}) {
  const onStep = vi.fn()
  const onChange = vi.fn()
  const { rerender, unmount } = render(
    <WheelNumberInput value="3" ariaLabel="Sides" onStep={onStep} onChange={onChange} {...props} />,
  )
  const input = screen.getByRole('spinbutton', { name: 'Sides' }) as HTMLInputElement
  return { input, onStep, onChange, rerender, unmount }
}

describe('WheelNumberInput wheel step', () => {
  it('commits value plus one on wheel up', () => {
    const { input, onStep } = renderWheel({ value: '10' })
    fireEvent.wheel(input, { deltaY: -100 })
    expect(onStep).toHaveBeenCalledWith(11)
  })

  it('steps a focused decimal value without float noise', () => {
    const { input, onStep } = renderWheel({ value: '6.3' })
    fireEvent.focus(input)
    fireEvent.wheel(input, { deltaY: -100 })
    expect(onStep).toHaveBeenCalledWith(7.3)
  })

  it('refuses a step at a rejected boundary instead of committing', () => {
    const accept = (n: number) => n >= 3
    const { input, onStep } = renderWheel({ value: '3', accept })
    fireEvent.wheel(input, { deltaY: 100 })  // would step to 2, below the min
    expect(onStep).not.toHaveBeenCalled()
  })

  it('still prevents default when the step is refused', () => {
    const accept = (n: number) => n >= 3
    const { input } = renderWheel({ value: '3', accept })
    const ev = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true })
    input.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
  })
})

describe('WheelNumberInput text', () => {
  // `store` is the caller's rule: what the document holds after a report.
  function renderStored(initial: string, store: (raw: string) => string = raw => raw === '' ? '' : String(Number(raw))) {
    const reported: string[] = []
    let value = initial
    const box = () => (
      <WheelNumberInput
        value={value}
        ariaLabel="Sides"
        onStep={() => {}}
        onChange={raw => { reported.push(raw); value = store(raw); rerender(box()) }}
      />
    )
    const { rerender } = render(box())
    return {
      reported,
      input: screen.getByRole('spinbutton', { name: 'Sides' }) as HTMLInputElement,
      replace: (next: string) => { value = next; rerender(box()) },
    }
  }

  it('keeps a refused number while it is typed and shows the stored one on leaving', () => {
    const { input, reported } = renderStored('3', () => '3')
    typeOver(input, '42')
    expect(visibleText(input)).toBe('42')
    expect(reported).toEqual(['4', '42'])
    fireEvent.blur(input)
    expect(visibleText(input)).toBe('3')
  })

  it('reports nothing for a half-typed number, and an empty box once', () => {
    const { input, reported } = renderStored('3')
    typeOver(input, '-')
    expect(reported).toEqual([])
    backspace(input)
    expect(reported).toEqual([''])
    typeOver(input, '1e')
    expect(reported).toEqual(['', '1'])
  })

  it('reports minus zero as zero and keeps it on screen', () => {
    const { input, reported } = renderStored('3')
    typeOver(input, '-0')
    expect(reported).toEqual(['0'])
    expect(visibleText(input)).toBe('-0')
  })

  it.each(TRAILING_POINTS)('leaves no trailing point behind, read as %s', point => {
    const { input } = renderStored('3')
    typeOver(input, '1.', point)
    expect(visibleText(input)).toBe('1.')
    fireEvent.blur(input)
    expect(visibleText(input)).toBe('1')
    typeOver(input, '1.5', point)
    backspace(input)
    fireEvent.blur(input)
    // As bad input the point reports nothing, so 1.5 is still the stored number.
    expect(visibleText(input)).toBe(point === 'number' ? '1' : '1.5')
  })

  it('shows the stored number on leaving, also over an equal one and in an unset box', () => {
    const { input } = renderStored('3')
    typeOver(input, '1.0')
    fireEvent.blur(input)
    expect(visibleText(input)).toBe('1')
    clearBox(input)
    typeOver(input, '-')
    fireEvent.blur(input)
    expect(visibleText(input)).toBe('')
  })

  it('leaves an untouched box alone on leaving', () => {
    const { input, reported } = renderStored('3')
    fireEvent.focus(input)
    fireEvent.blur(input)
    expect(visibleText(input)).toBe('3')
    expect(reported).toEqual([])
  })

  it('keeps an equal number from outside as typed and follows a different one', () => {
    const { input, replace } = renderStored('3', () => '3')
    typeOver(input, '5.0')
    replace('5')
    expect(visibleText(input)).toBe('5.0')
    replace('6')
    expect(visibleText(input)).toBe('6')
    typeOver(input, '-')
    replace('7')
    expect(visibleText(input)).toBe('7')
  })
})
