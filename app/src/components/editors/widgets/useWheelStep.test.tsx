import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { useWheelStep } from './useWheelStep'

interface BoxProps {
  value: string
  onStep: (next: number) => void
  enabled?: boolean
  mounted?: boolean
  swapKey?: number
}

// Mirrors WheelNumberInput's readText pattern so the hook sees the same live
// DOM value the real callers read.
function Box({ value, onStep, enabled = true, mounted = true, swapKey = 0 }: BoxProps) {
  const ref = useWheelStep({
    readText: () => ref.current?.value ?? '',
    enabled,
    onStep,
  })
  if (!mounted) return null
  return <input key={swapKey} ref={ref} defaultValue={value} aria-label="box" />
}

describe('useWheelStep', () => {
  it('steps an input that appears after the first render', () => {
    const onStep = vi.fn()
    const { rerender } = render(<Box value="10" onStep={onStep} mounted={false} />)
    expect(screen.queryByRole('textbox')).toBeNull()

    rerender(<Box value="10" onStep={onStep} />)
    fireEvent.wheel(screen.getByRole('textbox'), { deltaY: -100 })

    expect(onStep).toHaveBeenCalledWith(11)
  })

  it('attaches and detaches as enabled toggles false -> true -> false', () => {
    const onStep = vi.fn()
    const { rerender } = render(<Box value="10" onStep={onStep} enabled={false} />)
    const input = screen.getByRole('textbox')

    fireEvent.wheel(input, { deltaY: -100 })
    expect(onStep).not.toHaveBeenCalled()

    rerender(<Box value="10" onStep={onStep} enabled />)
    fireEvent.wheel(input, { deltaY: -100 })
    expect(onStep).toHaveBeenCalledTimes(1)
    expect(onStep).toHaveBeenCalledWith(11)

    rerender(<Box value="10" onStep={onStep} enabled={false} />)
    fireEvent.wheel(input, { deltaY: -100 })
    expect(onStep).toHaveBeenCalledTimes(1)
  })

  it('follows an element swap without double stepping', () => {
    const onStep = vi.fn()
    const { rerender, unmount } = render(<Box value="10" onStep={onStep} swapKey={1} />)
    const oldInput = screen.getByRole('textbox')

    rerender(<Box value="10" onStep={onStep} swapKey={2} />)
    const newInput = screen.getByRole('textbox')
    expect(newInput).not.toBe(oldInput)

    fireEvent.wheel(oldInput, { deltaY: -100 })
    expect(onStep).not.toHaveBeenCalled()

    fireEvent.wheel(newInput, { deltaY: -100 })
    expect(onStep).toHaveBeenCalledTimes(1)
    expect(onStep).toHaveBeenCalledWith(11)

    unmount()
    fireEvent.wheel(newInput, { deltaY: -100 })
    expect(onStep).toHaveBeenCalledTimes(1)
  })
})
