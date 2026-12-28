// Typing a mate offset key by key, with a parent that stores each value and
// hands it back. Every keystroke is a document write, and the number coming
// back used to replace the text: "-0" came back as 0 and lost its minus, "1.0"
// came back as 1 and made 1.05 into 15.

import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MateEditor } from '@/components/layout/MateEditor'
import type { MateFeatureDef } from '@/types/cad'
import type { MateParamPatch } from '@/utils/assemblyMutations'
import { backspace, clearBox, TRAILING_POINTS, typeOver, visibleText } from '@/testing/typeNumberKeys'

const REFS = { ref_a: { part: 'h1', anchor: 'a1' }, ref_b: { part: 'h2', anchor: 'b1' } }

function renderStored(initial: Partial<MateFeatureDef>) {
  const patches: MateParamPatch[] = []
  let current = { kind: 'fixed', ...REFS, ...initial } as MateFeatureDef
  const editor = (id: string) => (
    <MateEditor
      featureId={id}
      mate={current}
      activeField={null}
      onArmField={() => {}}
      onClearRef={() => {}}
      onUpdate={patch => {
        patches.push(patch)
        const next = { ...current, ...patch } as Record<string, unknown>
        for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key]
        current = next as unknown as MateFeatureDef
        rerender(editor(id))
      }}
    />
  )
  const { rerender } = render(editor('m1'))
  return {
    patches,
    stored: () => current,
    // A document change that did not come from this editor (undo, another mate).
    replace: (patch: Partial<MateFeatureDef>, id = 'm1') => {
      current = { kind: current.kind, ...REFS, ...patch } as MateFeatureDef
      rerender(editor(id))
    },
  }
}

const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement
const offset = (axis?: 'X' | 'Y' | 'Z') => field(axis ? `Offset ${axis}, millimetres` : 'Offset, millimetres')
const reverse = (axis?: 'X' | 'Y' | 'Z') =>
  screen.getByRole('button', { name: axis ? `Reverse direction ${axis}` : 'Reverse direction' }) as HTMLButtonElement

const WHOLE = ['-5', '100', '1e2'].map(typed => [typed, 'number'] as const)
const withPoint = (numbers: string[]) => numbers.flatMap(typed => TRAILING_POINTS.map(point => [typed, point] as const))
const NUMBERS = [...WHOLE, ...withPoint(['-0.2', '-0.05', '-.2', '1.05', '-1.05', '0.05'])]

describe('MateEditor typed key by key', () => {
  it.each(NUMBERS)('takes %s, trailing point as %s, in a vector offset box', (typed, point) => {
    const { stored } = renderStored({ offset: { x: 3, y: 7 } })
    typeOver(offset('X'), typed, point)
    expect(visibleText(offset('X'))).toBe(typed)
    expect(stored().offset).toEqual({ x: Number(typed), y: 7 })
  })

  it.each(NUMBERS)('takes %s, trailing point as %s, in an unset vector offset box', (typed, point) => {
    const { stored } = renderStored({})
    typeOver(offset('X'), typed, point)
    expect(visibleText(offset('X'))).toBe(typed)
    expect(stored().offset).toEqual({ x: Number(typed) })
  })

  it.each(NUMBERS)('takes %s, trailing point as %s, in the single offset box', (typed, point) => {
    const { stored } = renderStored({ kind: 'parallel_plane_distance', offset: 3 })
    typeOver(offset(), typed, point)
    expect(visibleText(offset())).toBe(typed)
    expect(stored().offset).toBe(Number(typed))
  })

  it.each([
    ['copy_rotation', 'ratio', 'Ratio'],
    ['tangential', 'radius', 'Radius'],
  ] as const)('takes -0.2 and 1.05 in the %s mate %s box', (kind, key, name) => {
    const { stored } = renderStored({ kind, [key]: 3 })
    const input = screen.getByText(name).closest('.feature-field-row')!.querySelector('input')!
    for (const [typed, point] of withPoint(['-0.2', '1.05'])) {
      typeOver(input, typed, point)
      expect(visibleText(input)).toBe(typed)
      expect(stored()[key]).toBe(Number(typed))
    }
  })

  it.each(withPoint(['-0.2', '1.05']))('takes %s, trailing point as %s, in an angle and a bound', (typed, point) => {
    const { stored } = renderStored({ kind: 'rotating', angle: 3, limit_min: -3 })
    typeOver(field('Angle, degrees'), typed, point)
    typeOver(field('Min angle, degrees'), typed, point)
    expect(visibleText(field('Angle, degrees'))).toBe(typed)
    expect(visibleText(field('Min angle, degrees'))).toBe(typed)
    expect(stored()).toMatchObject({ angle: Number(typed), limit_min: Number(typed) })
  })

  it.each([
    ['vector', { offset: { x: 0.2 } }, 'X'],
    ['single', { kind: 'tangential', offset: 0.2 }, undefined],
  ] as const)('writes nothing for a lone minus in the %s box and restores the value on leaving', (_, mate, axis) => {
    const { patches } = renderStored(mate as Partial<MateFeatureDef>)
    typeOver(offset(axis), '-')
    expect(visibleText(offset(axis))).toBe('-')
    fireEvent.blur(offset(axis))
    expect(visibleText(offset(axis))).toBe('0.2')
    expect(patches).toEqual([])
  })

  it('drops a lone minus from an unset box on leaving', () => {
    const { patches } = renderStored({})
    typeOver(offset('X'), '-')
    fireEvent.blur(offset('X'))
    expect(visibleText(offset('X'))).toBe('')
    expect(patches).toEqual([])
  })

  it('keeps the last complete number while an exponent is half typed', () => {
    const { stored } = renderStored({ kind: 'tangential', offset: 3 })
    typeOver(offset(), '1e')
    expect(stored().offset).toBe(1)
    typeOver(offset(), '1e2')
    expect(stored().offset).toBe(100)
  })

  it('unsets the offset when the box is emptied, also past a lone minus', () => {
    const { stored, replace } = renderStored({ offset: { x: 0.2 } })
    clearBox(offset('X'))
    expect(stored().offset).toBeUndefined()
    replace({ offset: { x: 0.2 } })
    typeOver(offset('X'), '-')
    backspace(offset('X'))
    expect(stored().offset).toBeUndefined()
    expect(visibleText(offset('X'))).toBe('')
  })

  it('shows the stored number on leaving', () => {
    renderStored({ offset: { x: 3 } })
    typeOver(offset('X'), '1.0')
    expect(visibleText(offset('X'))).toBe('1.0')
    fireEvent.blur(offset('X'))
    expect(visibleText(offset('X'))).toBe('1')
  })

  it('never stores minus zero, whose sign would reach the saved file', () => {
    const { stored } = renderStored({ kind: 'tangential', offset: 3 })
    typeOver(offset(), '-0')
    expect(Object.is(stored().offset, 0)).toBe(true)
  })

  it('follows an undo, a wheel step and another mate over typed text', () => {
    const { stored, replace } = renderStored({ offset: { x: 2 } })
    typeOver(offset('X'), '1.0')
    replace({ offset: { x: 2 } })
    expect(visibleText(offset('X'))).toBe('2')
    typeOver(offset('X'), '1.0')
    fireEvent.wheel(offset('X'), { deltaY: -100 })
    expect(visibleText(offset('X'))).toBe('2')
    expect(stored().offset).toEqual({ x: 2 })
    // The next mate holds the same number, so only its identity tells them apart.
    typeOver(offset('X'), '2.0')
    replace({ offset: { x: 2 } }, 'm2')
    expect(visibleText(offset('X'))).toBe('2')
    typeOver(offset('X'), '-')
    replace({ offset: { x: 2 } }, 'm3')
    expect(visibleText(offset('X'))).toBe('2')
  })

  it('leaves a component it cannot show as a number in place', () => {
    const { stored } = renderStored({ offset: { x: 'width', y: 1 } } as unknown as Partial<MateFeatureDef>)
    typeOver(offset('Y'), '4')
    expect(stored().offset).toEqual({ x: 'width', y: 4 })
  })
})

describe('MateEditor reverse direction', () => {
  it('changes the sign of one axis only, and back', () => {
    const { stored, patches } = renderStored({ offset: { x: 0.2, y: 3 } })
    fireEvent.click(reverse('X'))
    expect(stored().offset).toEqual({ x: -0.2, y: 3 })
    expect(visibleText(offset('X'))).toBe('-0.2')
    fireEvent.click(reverse('X'))
    expect(stored().offset).toEqual({ x: 0.2, y: 3 })
    expect(patches).toHaveLength(2)
  })

  it('reverses the single box', () => {
    const { stored } = renderStored({ kind: 'parallel_plane_distance', offset: 0.2 })
    fireEvent.click(reverse())
    expect(stored().offset).toBe(-0.2)
  })

  it('is pressed while the number is negative, however it got there', () => {
    renderStored({ offset: { x: 0.2, y: -3 } })
    expect(reverse('X').getAttribute('aria-pressed')).toBe('false')
    expect(reverse('Y').getAttribute('aria-pressed')).toBe('true')
    typeOver(offset('X'), '-1')
    expect(reverse('X').getAttribute('aria-pressed')).toBe('true')
  })

  it('has nothing to reverse at zero or in an empty box', () => {
    renderStored({ offset: { x: 0, y: 1 } })
    expect(reverse('X').disabled).toBe(true)
    expect(reverse('Y').disabled).toBe(false)
    expect(reverse('Z').disabled).toBe(true)
  })

  it('sits after the unit, and the angle keeps only its quarter turn', () => {
    renderStored({ offset: { x: 1 }, angle: 90 })
    const box = offset('X').closest('.field-unit-box')!
    expect([...box.children].at(-2)!.textContent).toBe('mm')
    expect(box.lastElementChild).toBe(reverse('X'))
    const angleButtons = field('Angle, degrees').closest('.field-unit-box')!.querySelectorAll('button')
    expect([...angleButtons].map(b => b.getAttribute('aria-label'))).toEqual(['Add 90 degrees'])
  })
})
