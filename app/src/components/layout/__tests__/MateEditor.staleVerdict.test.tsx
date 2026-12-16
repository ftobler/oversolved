import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { MateEditor } from '@/components/layout/MateEditor'
import { AssemblyEditPanel } from '@/components/layout/AssemblyEditPanel'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import type { MateFeatureDef } from '@/types/cad'
import { mateSolveKey } from '@/utils/mateSolveKey'

const before: MateFeatureDef = {
  kind: 'fixed',
  label: 'Fixed 1',
  ref_a: { part: 'h1', anchor: 'a1' },
  ref_b: { part: '', anchor: '' },
}
const after: MateFeatureDef = { ...before, ref_b: { part: 'h2', anchor: 'b1' } }

// The stored status was solved while ref_b was still empty; the document now
// holds the picked ref.
const staleStatus: AssemblySolveStatus = {
  verdict: 'none',
  residualNorm: 0,
  rank: 0,
  dof: 0,
  iters: 0,
  mates: {
    m1: {
      solvedKey: mateSolveKey(before),
      stale: true,
      staleRefs: ['ref_b'],
    },
  },
  parts: {},
}

const editorProps = {
  featureId: 'm1',
  mate: after,
  status: staleStatus,
  activeField: null,
  labelFor: (handle: string) => (handle === 'h1' ? 'Bracket' : 'Flange'),
  kindOf: () => 'plane' as const,
  onArmField: vi.fn(),
  onClearRef: vi.fn(),
  onUpdate: vi.fn(),
}

describe('MateEditor stale verdict gating', () => {
  it('does not strike through a freshly picked ref when the stored result is stale for older refs', () => {
    const { container } = render(<MateEditor {...editorProps} />)
    const chips = container.querySelectorAll('.feature-pick-chip-item')
    expect(chips).toHaveLength(2)
    expect(chips[0].classList.contains('unresolved')).toBe(false)
    expect(chips[1].classList.contains('unresolved')).toBe(false)
    expect(chips[1].classList.contains('failed')).toBe(false)
  })

  it('shows no status error for the same stale result in the edit card', () => {
    const { container } = render(
      <AssemblyEditPanel
        editing={{ kind: 'mate', id: 'm1' }}
        instances={[]}
        mates={[{ id: 'm1', mate: after }]}
        status={staleStatus}
        onCommitInstance={vi.fn()}
        onCancelInstance={vi.fn()}
        onCommitMate={vi.fn()}
        onCancelMate={vi.fn()}
        renderInstanceEditor={() => null}
        renderMateEditor={mate => <MateEditor {...editorProps} featureId={mate.id} mate={mate.mate} />}
      />,
    )
    expect(container.querySelector('.feature-status-panel')).toBeNull()
    expect(container.querySelector('.feature-pick-chip-item.unresolved')).toBeNull()
  })
})
