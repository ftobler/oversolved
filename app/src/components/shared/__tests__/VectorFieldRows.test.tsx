// The vector control every assembly editor now draws: a group caption and one
// ordinary field row per axis. These pin the shape the callers rely on, the
// accessible names that keep the drive and the editor tests finding the boxes,
// and the per-axis index the commit callbacks receive.

import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { VectorFieldRows } from '@/components/shared/VectorFieldRows'

const AXES = ['X', 'Y', 'Z'] as const

function renderRows(overrides: Partial<React.ComponentProps<typeof VectorFieldRows>> = {}) {
  const onChange = vi.fn()
  const onStep = vi.fn()
  const utils = render(
    <VectorFieldRows
      label="Position"
      axes={AXES}
      values={['1', '2', '3']}
      quantity="length"
      ariaPrefix="Position"
      onChange={onChange}
      onStep={onStep}
      {...overrides}
    />,
  )
  return { onChange, onStep, ...utils }
}

function rows(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('.feature-field-row')]
}

describe('VectorFieldRows', () => {
  it('draws the group caption and one row per axis, in order', () => {
    const { container } = renderRows()
    expect(screen.getByText('Position')).toBeTruthy()
    const drawn = rows(container)
    expect(drawn).toHaveLength(3)
    expect(drawn.map(row => row.querySelector('.feature-field-label')?.textContent))
      .toEqual(['X', 'Y', 'Z'])
    expect(drawn.map(row => row.querySelector<HTMLInputElement>('input')?.value))
      .toEqual(['1', '2', '3'])
  })

  it('keeps the accessible names the editors and the drive already use', () => {
    renderRows()
    expect((screen.getByLabelText('Position X, millimetres') as HTMLInputElement).value).toBe('1')
    expect((screen.getByLabelText('Position Y, millimetres') as HTMLInputElement).value).toBe('2')
    expect((screen.getByLabelText('Position Z, millimetres') as HTMLInputElement).value).toBe('3')
  })

  it('carries the quantity into the box unit and accessible name', () => {
    renderRows({ label: 'Rotation', quantity: 'angle', ariaPrefix: 'Rotation' })
    expect(screen.getByLabelText('Rotation Y, degrees')).toBeTruthy()
  })

  it('reports the axis index of the edited box', () => {
    const { onChange } = renderRows()
    fireEvent.change(screen.getByLabelText('Position Y, millimetres'), { target: { value: '9' } })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(1, '9')
  })

  it('reports the axis index of a wheel step', () => {
    const { onStep } = renderRows()
    fireEvent.wheel(screen.getByLabelText('Position Z, millimetres'), { deltaY: -100 })
    expect(onStep).toHaveBeenCalledWith(2, 4)
  })

  it('passes a placeholder through to every box', () => {
    renderRows({ values: ['', '', ''], placeholder: '0' })
    for (const axis of AXES) {
      const box = screen.getByLabelText(`Position ${axis}, millimetres`) as HTMLInputElement
      expect(box.placeholder).toBe('0')
    }
  })
})
