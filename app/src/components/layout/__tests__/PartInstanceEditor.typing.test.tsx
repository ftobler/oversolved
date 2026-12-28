// Typing a part's placement key by key. The page hands the editor a pose frozen
// when it opened, while a caller without one echoes the stored transform; the
// boxes must take the same numbers either way.

import { useState } from 'react'
import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { PartInstanceEditor } from '@/components/layout/PartInstanceEditor'
import type { PartInstance, Transform3D } from '@/types/cad'
import type { EulerDeg } from '@/utils/assemblyMutations'
import { IDENTITY_TRANSFORM, quatFromEulerXyz } from '@/utils/transform3d'
import { clearBox, TRAILING_POINTS, typeOver, visibleText } from '@/testing/typeNumberKeys'

function rotated(t: Transform3D, { rx, ry, rz }: EulerDeg): Transform3D {
  const rad = Math.PI / 180
  const [qx, qy, qz, qw] = quatFromEulerXyz([rx * rad, ry * rad, rz * rad])
  return { ...t, qx, qy, qz, qw }
}

function renderStored(frozen: boolean) {
  const start: Transform3D = { ...IDENTITY_TRANSFORM, tx: 10, ty: 20, tz: 30 }
  let current = start
  let rotation: EulerDeg | null = null
  function Parent() {
    const [transform, setTransform] = useState(start)
    const store = (next: Transform3D) => { current = next; setTransform(next) }
    const instance: PartInstance = { handle: 'h1', doc_id: 'd', doc_rev: 1, visible: true, transform }
    return (
      <PartInstanceEditor
        instance={instance}
        pose={frozen ? start : undefined}
        onSetFixed={() => {}}
        onSetPosition={pos => store({ ...current, ...pos })}
        onSetRotation={euler => { rotation = euler; store(rotated(current, euler)) }}
      />
    )
  }
  render(<Parent />)
  return { stored: () => current, rotation: () => rotation }
}

const position = (axis: string) => screen.getByLabelText(`Position ${axis}, millimetres`) as HTMLInputElement
const rotation = (axis: string) => screen.getByLabelText(`Rotation ${axis}, degrees`) as HTMLInputElement

describe.each([['an echoed', false], ['a frozen', true]])('PartInstanceEditor typed over %s pose', (_, frozen) => {
  it.each(
    ['-5', '-0.2', '-0.05', '-.2', '1.05', '-1.05', '0.05'].flatMap(typed => TRAILING_POINTS.map(point => [typed, point] as const)),
  )('takes %s, trailing point as %s', (typed, point) => {
    const editor = renderStored(frozen)
    typeOver(position('X'), typed, point)
    typeOver(rotation('X'), typed, point)
    expect(visibleText(position('X'))).toBe(typed)
    expect(visibleText(rotation('X'))).toBe(typed)
    expect(editor.stored()).toMatchObject({ tx: Number(typed), ty: 20, tz: 30 })
    expect(editor.rotation()).toEqual({ rx: Number(typed), ry: 0, rz: 0 })
  })

  it('carries an axis typed earlier when another one is typed', () => {
    const editor = renderStored(frozen)
    typeOver(position('X'), '5')
    typeOver(position('Y'), '6')
    expect(editor.stored()).toMatchObject({ tx: 5, ty: 6, tz: 30 })
  })

  it('shows the last number again when a box is left empty or half typed', () => {
    const editor = renderStored(frozen)
    typeOver(position('X'), '1.0')
    fireEvent.blur(position('X'))
    expect(visibleText(position('X'))).toBe('1')
    for (const box of [position('X'), rotation('Z')]) {
      const before = visibleText(box)
      clearBox(box)
      fireEvent.blur(box)
      expect(visibleText(box)).toBe(before)
      typeOver(box, '-')
      fireEvent.blur(box)
      expect(visibleText(box)).toBe(before)
    }
    expect(editor.stored()).toMatchObject({ tx: 1, ty: 20, tz: 30 })
  })
})

it('offers no reverse button: a placement has no direction to flip', () => {
  renderStored(true)
  expect(screen.queryByRole('button', { name: /Reverse direction/ })).toBeNull()
})
