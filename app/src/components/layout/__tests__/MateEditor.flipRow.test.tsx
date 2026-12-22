// The Flip row tells the viewport when the user is on it, so the drawn flip axis
// can brighten. A row that goes away under the pointer must take that back.
import { afterEach, describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MateEditor } from '@/components/layout/MateEditor'
import type { MateFeatureDef } from '@/types/cad'

const MATE: MateFeatureDef = {
  kind: 'fixed',
  ref_a: { part: 'h1', anchor: 'a1' },
  ref_b: { part: 'h2', anchor: 'b1' },
}

afterEach(() => { vi.restoreAllMocks() })

function setup() {
  const onFlipRowActive = vi.fn()
  const editor = (mate: MateFeatureDef) => (
    <MateEditor
      featureId="m1" mate={mate} activeField={null}
      onArmField={() => {}} onClearRef={() => {}} onUpdate={() => {}} onFlipRowActive={onFlipRowActive}
    />
  )
  const view = render(editor(MATE))
  const toggle = screen.getByRole('switch', { name: 'Flip' })
  return { onFlipRowActive, toggle, row: toggle.closest('label')!, view, editor }
}

describe('MateEditor Flip row', () => {
  it('reports the pointer entering and leaving the row', () => {
    const { onFlipRowActive, row } = setup()
    expect(onFlipRowActive).not.toHaveBeenCalled()
    fireEvent.pointerEnter(row)
    expect(onFlipRowActive.mock.calls).toEqual([['m1']])
    fireEvent.pointerLeave(row)
    expect(onFlipRowActive).toHaveBeenLastCalledWith(null)
  })

  it('reports keyboard focus, but not the focus a mouse click leaves', () => {
    const { onFlipRowActive, toggle } = setup()
    const matches = vi.spyOn(toggle, 'matches').mockReturnValue(false)
    fireEvent.focus(toggle)
    expect(onFlipRowActive).not.toHaveBeenCalled()
    fireEvent.blur(toggle)
    matches.mockImplementation(selector => selector === ':focus-visible')
    fireEvent.focus(toggle)
    expect(onFlipRowActive).toHaveBeenLastCalledWith('m1')
    fireEvent.blur(toggle)
    expect(onFlipRowActive).toHaveBeenLastCalledWith(null)
  })

  it('takes it back when the card closes under the pointer', () => {
    const { onFlipRowActive, row, view } = setup()
    fireEvent.pointerEnter(row)
    view.unmount()
    expect(onFlipRowActive).toHaveBeenLastCalledWith(null)
  })

  it('takes it back when a kind change drops the row', () => {
    const { onFlipRowActive, row, view, editor } = setup()
    fireEvent.pointerEnter(row)
    view.rerender(editor({ ...MATE, kind: 'spherical' }))
    expect(onFlipRowActive).toHaveBeenLastCalledWith(null)
  })
})
