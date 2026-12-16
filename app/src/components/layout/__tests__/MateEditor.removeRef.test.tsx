// A mate reference field looks like a pick chip, so it must offer the same
// Remove affordance. The shared chip markup lives in PickChip; this panel stays
// presentational and hands the clear and the re-arm back to the page.

import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MateEditor } from '@/components/layout/MateEditor'
import type { AssemblySolveStatus, MateResult } from '@/kernel/solveAssembly'
import type { MateFeatureDef } from '@/types/cad'

function mateWith(a: { part: string; anchor: string }, b: { part: string; anchor: string }): MateFeatureDef {
  return { kind: 'fixed', ref_a: a, ref_b: b }
}

function renderEditor(mate: MateFeatureDef, activeField: { featureId: string; field: 'ref_a' | 'ref_b' } | null = null) {
  const onClearRef = vi.fn()
  const onArmField = vi.fn()
  const onUpdate = vi.fn()
  render(
    <MateEditor
      featureId="m1"
      mate={mate}
      activeField={activeField}
      labelFor={handle => (handle === 'h1' ? 'Bracket' : undefined)}
      kindOf={() => 'plane'}
      onClearRef={onClearRef}
      onArmField={onArmField}
      onUpdate={onUpdate}
    />,
  )
  return { onClearRef, onArmField, onUpdate }
}

const PICKED = { part: 'h1', anchor: 'plane-a' }
const EMPTY = { part: '', anchor: '' }

describe('MateEditor reference removal', () => {
  it('shows a Remove button inside a filled chip', () => {
    renderEditor(mateWith(PICKED, EMPTY))
    const remove = screen.getByTitle('Remove')
    expect(remove.classList.contains('feature-pick-chip-item-remove')).toBe(true)
    expect(remove.closest('.feature-pick-chip-item')?.textContent).toContain('Face of Bracket')
  })

  it('clears the named slot and arms it without toggling the chip', () => {
    const { onClearRef, onArmField } = renderEditor(mateWith(PICKED, EMPTY))
    fireEvent.click(screen.getByTitle('Remove'))
    expect(onClearRef).toHaveBeenCalledWith('ref_a')
    // The remove click must not also bubble to the chip's own arm/toggle handler.
    expect(onArmField).toHaveBeenCalledTimes(1)
    expect(onArmField).toHaveBeenCalledWith({ featureId: 'm1', field: 'ref_a' })
  })

  it('arms the slot the remove button belongs to, not the other one', () => {
    const { onClearRef, onArmField } = renderEditor(mateWith(PICKED, { part: 'h2', anchor: 'plane-b' }))
    const removes = screen.getAllByTitle('Remove')
    fireEvent.click(removes[1])
    expect(onClearRef).toHaveBeenCalledWith('ref_b')
    expect(onArmField).toHaveBeenCalledWith({ featureId: 'm1', field: 'ref_b' })
  })

  it('shows no Remove button on an empty slot', () => {
    renderEditor(mateWith(EMPTY, EMPTY))
    expect(screen.queryByTitle('Remove')).toBeNull()
  })

  it('marks a stale reference unresolved and a failed mate\'s references failed, as the part chip does', () => {
    const chipOf = (field: 'ref_a' | 'ref_b') =>
      document.querySelectorAll('.feature-pick-chip-item')[field === 'ref_a' ? 0 : 1]
    const props = {
      featureId: 'm1', activeField: null, labelFor: () => 'Bracket', kindOf: () => 'plane' as const,
      onClearRef: vi.fn(), onArmField: vi.fn(), onUpdate: vi.fn(),
    }
    const mate = mateWith(PICKED, { part: 'h2', anchor: 'plane-b' })
    const withMate = (result: MateResult): AssemblySolveStatus => ({
      verdict: 'none', residualNorm: 0, rank: 0, dof: 0, iters: 0,
      mates: { m1: result }, parts: {},
    })
    const { rerender } = render(
      <MateEditor {...props} mate={mate} status={withMate({ stale: true, staleRefs: ['ref_b'] })} />,
    )
    expect(chipOf('ref_a').className).not.toMatch(/unresolved|failed/)
    expect(chipOf('ref_b').classList.contains('unresolved')).toBe(true)
    // The old assembly-only `stale` class is gone with its red.
    expect(document.querySelector('.stale')).toBeNull()

    rerender(
      <MateEditor {...props} mate={mate} status={withMate({ error: "unsupported mate kind 'worm_gear'" })} />,
    )
    expect(chipOf('ref_a').classList.contains('failed')).toBe(true)
    expect(chipOf('ref_b').classList.contains('failed')).toBe(true)
  })

  it('arms through the chip button, not through the Remove sibling', () => {
    const { onArmField } = renderEditor(mateWith(PICKED, EMPTY))
    const arm = document.querySelector('.mate-ref-chip .mate-ref-arm') as HTMLElement
    fireEvent.click(arm)
    expect(onArmField).toHaveBeenCalledTimes(1)
    expect(onArmField).toHaveBeenCalledWith({ featureId: 'm1', field: 'ref_a' })
  })
})
