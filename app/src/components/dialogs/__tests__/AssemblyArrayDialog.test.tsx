import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import AssemblyArrayDialog from '@/components/dialogs/AssemblyArrayDialog'

function renderDialog(props: Partial<React.ComponentProps<typeof AssemblyArrayDialog>> = {}) {
  const onConfirm = vi.fn()
  const onCancel = vi.fn()
  const utils = render(
    <AssemblyArrayDialog
      isOpen
      mode="linear"
      sourceCount={1}
      onConfirm={onConfirm}
      onCancel={onCancel}
      {...props}
    />,
  )
  return { onConfirm, onCancel, ...utils }
}

const numberBox = (label: string) =>
  screen.getByRole('spinbutton', { name: new RegExp(`^${label}`) }) as HTMLInputElement
const confirmButton = () => screen.getByRole('button', { name: 'Confirm' })
const axisButton = (group: string, name: string) =>
  within(screen.getByRole('group', { name: group })).getByRole('button', { name })

describe('AssemblyArrayDialog', () => {
  it('renders the linear fields and defaults', () => {
    renderDialog()
    expect(screen.getByText('Linear array')).toBeTruthy()
    expect(numberBox('Count').value).toBe('2')
    expect(numberBox('Pitch').value).toBe('20')
    expect(screen.getByRole('switch', { name: 'Invert' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByRole('switch', { name: 'Centered' })).toHaveAttribute('aria-checked', 'false')
    expect(axisButton('Direction', 'X')).toHaveAttribute('aria-pressed', 'true')
    expect(axisButton('Direction', 'Y')).toHaveAttribute('aria-pressed', 'false')
    expect(axisButton('Direction', 'Z')).toHaveAttribute('aria-pressed', 'false')
    expect(confirmButton()).not.toBeDisabled()
    // The shared Dialog shell has no dialog role; nothing here assumes one.
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('renders the circular fields and defaults', () => {
    renderDialog({ mode: 'circular' })
    expect(screen.getByText('Circular array')).toBeTruthy()
    expect(numberBox('Count').value).toBe('4')
    expect(numberBox('Angle').value).toBe('360')
    expect(screen.getByRole('switch', { name: 'Equal spacing' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('switch', { name: 'Centered' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByRole('switch', { name: 'Invert axis' })).toHaveAttribute('aria-checked', 'false')
    expect(axisButton('Axis', 'Y')).toHaveAttribute('aria-pressed', 'true')
    expect(axisButton('Axis', 'X')).toHaveAttribute('aria-pressed', 'false')
  })

  it('updates the X/Y/Z choice and passes it in the parsed params', () => {
    const { onConfirm } = renderDialog()
    fireEvent.click(axisButton('Direction', 'Z'))
    fireEvent.click(confirmButton())
    expect(onConfirm).toHaveBeenCalledWith('linear', {
      count: 2, pitch: 20, axis: 'z', invert: false, centered: false,
    })
  })

  it('updates the circular choices and passes the parsed params', () => {
    const { onConfirm } = renderDialog({ mode: 'circular' })
    fireEvent.change(numberBox('Count'), { target: { value: '6' } })
    fireEvent.change(numberBox('Angle'), { target: { value: '180' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Centered' }))
    fireEvent.click(axisButton('Axis', 'X'))
    fireEvent.click(screen.getByRole('switch', { name: 'Invert axis' }))
    fireEvent.click(confirmButton())
    expect(onConfirm).toHaveBeenCalledWith('circular', {
      count: 6, angle: 180, equalSpacing: true, centered: true, axis: 'x', invertAxis: true,
    })
  })

  it('disables Confirm and states an invalid count refusal', () => {
    renderDialog()
    fireEvent.change(numberBox('Count'), { target: { value: '0' } })
    expect(confirmButton()).toBeDisabled()
    expect(screen.getByRole('alert').textContent).toContain('whole number of at least 1')
  })

  it('disables Confirm and states the pitch refusal', () => {
    renderDialog()
    fireEvent.change(numberBox('Pitch'), { target: { value: '-5' } })
    expect(confirmButton()).toBeDisabled()
    expect(screen.getByRole('alert').textContent).toContain('must be 0 or more')
  })

  it('refuses an invalid circular angle and an equal-spaced angle past 360', () => {
    renderDialog({ mode: 'circular' })
    fireEvent.change(numberBox('Angle'), { target: { value: '0' } })
    expect(confirmButton()).toBeDisabled()
    expect(screen.getByRole('alert').textContent).toContain('reverse the sense with Invert axis')
    fireEvent.change(numberBox('Angle'), { target: { value: '400' } })
    expect(confirmButton()).toBeDisabled()
    expect(screen.getByRole('alert').textContent).toContain('more than a full turn')
  })

  it('refuses a coincident circular step with the shared message', () => {
    renderDialog({ mode: 'circular' })
    fireEvent.change(numberBox('Count'), { target: { value: '5' } })
    fireEvent.change(numberBox('Angle'), { target: { value: '90' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Equal spacing' }))
    expect(confirmButton()).toBeDisabled()
    expect(screen.getByRole('alert').textContent).toContain('lands on instance')
  })

  it('shows the count 1 hint and disables Confirm so no empty array lands', () => {
    const { onConfirm } = renderDialog()
    fireEvent.change(numberBox('Count'), { target: { value: '1' } })
    expect(confirmButton()).toBeDisabled()
    expect(screen.getByText('1 keeps only the original')).toBeTruthy()
    fireEvent.click(confirmButton())
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('closes on Cancel and Escape without confirming', () => {
    const { onConfirm, onCancel } = renderDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(2)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('starts from defaults on reopening', () => {
    const { onConfirm, rerender } = renderDialog()
    fireEvent.change(numberBox('Count'), { target: { value: '7' } })
    expect(numberBox('Count').value).toBe('7')
    rerender(
      <AssemblyArrayDialog
        isOpen={false}
        mode="linear"
        sourceCount={1}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />,
    )
    rerender(
      <AssemblyArrayDialog
        isOpen
        mode="linear"
        sourceCount={1}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />,
    )
    expect(numberBox('Count').value).toBe('2')
    expect(numberBox('Pitch').value).toBe('20')
  })

  it('resets to the new mode defaults when the mode changes', () => {
    const { rerender, onConfirm } = renderDialog()
    fireEvent.change(numberBox('Count'), { target: { value: '7' } })
    rerender(
      <AssemblyArrayDialog
        isOpen
        mode="circular"
        sourceCount={1}
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />,
    )
    expect(screen.getByText('Circular array')).toBeTruthy()
    expect(numberBox('Count').value).toBe('4')
    expect(numberBox('Angle').value).toBe('360')
  })
})
