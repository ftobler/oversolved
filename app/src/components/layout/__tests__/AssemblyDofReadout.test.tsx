// The assembly's DOF readout: the remaining freedom as plain text, and nothing
// when the assembly is fully constrained, unsolved or in error.

import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import AssemblyDofReadout from '@/components/layout/AssemblyDofReadout'
import { useAssemblyStore } from '@/stores/assemblyStore'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'

function status(overrides: Partial<AssemblySolveStatus> = {}): AssemblySolveStatus {
  return { verdict: 'none', residualNorm: 0, rank: 0, dof: 0, iters: 0, mates: {}, parts: {}, ...overrides }
}

function show(solveStatus: AssemblySolveStatus | null) {
  useAssemblyStore.setState({ solveStatus })
  return render(<AssemblyDofReadout />)
}

describe('AssemblyDofReadout', () => {
  beforeEach(() => useAssemblyStore.setState({ solveStatus: null }))

  it('says one degree of freedom in the singular', () => {
    show(status({ verdict: 'underconstrained', dof: 1 }))
    expect(screen.getByTestId('assembly-dof-readout').textContent).toBe('1 degree of freedom')
  })

  it('says degrees of freedom in the plural', () => {
    show(status({ verdict: 'underconstrained', dof: 3 }))
    expect(screen.getByTestId('assembly-dof-readout').textContent).toBe('3 degrees of freedom')
  })

  it('shows nothing when fully constrained', () => {
    const { container } = show(status({ verdict: 'fully_constrained' }))
    expect(container.textContent).toBe('')
  })

  it('shows nothing before a solve', () => {
    const { container } = show(null)
    expect(container.textContent).toBe('')
  })

  it('shows nothing for a trivial or failed verdict even with a stale dof', () => {
    expect(show(status({ verdict: 'none', dof: 2 })).container.textContent).toBe('')
    expect(show(status({ verdict: 'failed', dof: 2 })).container.textContent).toBe('')
  })

  it('shows nothing for an error verdict, the mate rows and toast have it', () => {
    const { container } = show(status({ verdict: 'overconstrained', dof: 2 }))
    expect(container.textContent).toBe('')
  })
})
