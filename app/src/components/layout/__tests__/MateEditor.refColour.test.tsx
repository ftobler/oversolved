// Reference A's chip keeps the shared edit pink; reference B's shell carries
// mate-ref-chip--b so the sheet paints it in the mate-reference violet-blue.
// The fault looks keep their precedence: a stale B chip is still unresolved.
import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { MateEditor } from '@/components/layout/MateEditor'
import type { AssemblySolveStatus, MateResult } from '@/kernel/solveAssembly'
import type { MateFeatureDef } from '@/types/cad'

function mate(): MateFeatureDef {
  return {
    kind: 'fixed',
    ref_a: { part: 'h1', anchor: 'a1' },
    ref_b: { part: 'h2', anchor: 'b1' },
  }
}

function renderEditor(result?: MateResult) {
  const status: AssemblySolveStatus | undefined = result
    ? { verdict: 'none', residualNorm: 0, rank: 0, dof: 0, iters: 0, mates: { m1: result }, parts: {} }
    : undefined
  render(
    <MateEditor
      featureId="m1"
      mate={mate()}
      status={status}
      activeField={null}
      labelFor={handle => (handle === 'h1' ? 'Bracket' : 'Base')}
      kindOf={() => 'plane'}
      onClearRef={vi.fn()}
      onArmField={vi.fn()}
      onUpdate={vi.fn()}
    />,
  )
}

function chips(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.mate-ref-chip'))
}

describe('MateEditor reference chip colour', () => {
  it('marks the B chip with mate-ref-chip--b and leaves A unmarked', () => {
    renderEditor()
    const [a, b] = chips()
    expect(a.classList.contains('mate-ref-chip--b')).toBe(false)
    expect(b.classList.contains('mate-ref-chip--b')).toBe(true)
  })

  it('keeps a stale B chip unresolved alongside its slot class', () => {
    renderEditor({ stale: true, staleRefs: ['ref_b'] })
    const [a, b] = chips()
    expect(b.classList.contains('mate-ref-chip--b')).toBe(true)
    expect(a.querySelector('.feature-pick-chip-item')?.classList.contains('unresolved')).toBe(false)
    expect(b.querySelector('.feature-pick-chip-item')?.classList.contains('unresolved')).toBe(true)
  })

  it('keeps a failed mate B chip in the failed look alongside its slot class', () => {
    renderEditor({ error: "unsupported mate kind 'worm_gear'" })
    const [a, b] = chips()
    expect(b.classList.contains('mate-ref-chip--b')).toBe(true)
    expect(a.querySelector('.feature-pick-chip-item')?.classList.contains('failed')).toBe(true)
    expect(b.querySelector('.feature-pick-chip-item')?.classList.contains('failed')).toBe(true)
  })
})
