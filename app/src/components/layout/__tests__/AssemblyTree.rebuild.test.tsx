// The assembly Parts header carries the part editor's Rebuild button. A rebuild
// is the user's escape hatch when a solve looks stuck, so it must be reachable
// from the tree and must show that the solve it asked for is running.

import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { AssemblyTree } from '@/components/layout/AssemblyTree'
import type { PartInstance, MateFeature } from '@/types/cad'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'

const instances: PartInstance[] = [
  { handle: 'p1', doc_id: 'doc-p1', doc_rev: 1, transform: { ...IDENTITY_TRANSFORM }, visible: true },
]
const mates: MateFeature[] = [
  { id: 'm1', mate: { kind: 'fixed', label: 'Fixed 1', ref_a: { part: 'p1', anchor: 'a1' }, ref_b: { part: 'p2', anchor: 'b1' } } },
]

const noop = () => {}

function renderTree(props: Partial<React.ComponentProps<typeof AssemblyTree>> = {}) {
  return render(
    <AssemblyTree
      instances={instances}
      builtins={[]}
      mates={mates}
      onOpenPartNewTab={noop}
      onDuplicateInstance={noop}
      onAlignInstance={noop}
      onDeleteInstance={noop}
      onToggleVisible={noop}
      onSetVisible={noop}
      onToggleFixed={noop}
      onToggleBuiltinVisible={noop}
      onEditInstance={noop}
      onCommitInstance={noop}
      onCancelInstance={noop}
      onCommitMate={noop}
      onCancelMate={noop}
      onDeleteMate={noop}
      onRequestRenameMate={noop}
      {...props}
    />,
  )
}

describe('AssemblyTree rebuild action', () => {
  it('renders a rebuild button in the Parts header when onRebuild is given', () => {
    const { container } = renderTree({ onRebuild: noop })
    const header = container.querySelector('.sidebar-top .sidebar-header') as HTMLElement
    expect(header).not.toBeNull()
    const button = within(header).getByRole('button', { name: /Rebuild geometry/i })
    // The assembly hint says what the assembly rebuild covers, and it rides in
    // the timing popover header instead of a native title beside it.
    expect(button).not.toHaveAttribute('title')
    fireEvent.mouseEnter(button)
    const popover = document.body.querySelector('.rebuild-timing-popover') as HTMLElement
    expect(popover.textContent).toContain('click to rebuild every part, clears cache')
    // The heading is still the header's text: the button contributes no label.
    expect(header.textContent).toBe('Parts')
  })

  it('renders no rebuild button without an onRebuild callback', () => {
    const { container } = renderTree()
    const header = container.querySelector('.sidebar-top .sidebar-header') as HTMLElement
    expect(within(header).queryByRole('button', { name: /Rebuild geometry/i })).toBeNull()
  })

  it('calls onRebuild on click', () => {
    const onRebuild = vi.fn()
    const { container } = renderTree({ onRebuild })
    const header = container.querySelector('.sidebar-top .sidebar-header') as HTMLElement
    fireEvent.click(within(header).getByRole('button', { name: /Rebuild geometry/i }))
    expect(onRebuild).toHaveBeenCalledTimes(1)
  })

  it('shows the spinner and is disabled while the solve is running', () => {
    const { container } = renderTree({ onRebuild: noop, isRebuilding: true })
    const header = container.querySelector('.sidebar-top .sidebar-header') as HTMLElement
    const button = within(header).getByRole('button', { name: /Rebuild geometry/i })
    expect(button).toBeDisabled()
    expect(button.querySelector('.rebuild-spinner')).not.toBeNull()
  })

  it('shows the icon and stays enabled when no solve is running', () => {
    const { container } = renderTree({ onRebuild: noop, isRebuilding: false })
    const header = container.querySelector('.sidebar-top .sidebar-header') as HTMLElement
    const button = within(header).getByRole('button', { name: /Rebuild geometry/i })
    expect(button).not.toBeDisabled()
    expect(button.querySelector('.rebuild-spinner')).toBeNull()
    expect(button.querySelector('.icon')).not.toBeNull()
  })

  // The sidebar card clips its children and the Parts card paints over them, so
  // the timing popover has to leave the card to be readable.
  it('portals the timing popover out of the sidebar card', async () => {
    const status: AssemblySolveStatus = {
      verdict: 'none', residualNorm: 0, rank: 0, dof: 0, iters: 0,
      mates: {}, parts: {},
      timings: { parts: {}, cached: [], mates: 2 },
    }
    const { container } = renderTree({ onRebuild: noop, status })
    const header = container.querySelector('.sidebar-top .sidebar-header') as HTMLElement
    fireEvent.mouseEnter(within(header).getByRole('button', { name: /Rebuild geometry/i }))

    await waitFor(() => expect(screen.getByText('Rebuild Times')).toBeInTheDocument())
    const popover = document.body.querySelector('.rebuild-timing-popover') as HTMLElement
    expect(header.contains(popover)).toBe(false)
    expect(popover.parentElement).toBe(document.body)
  })
})
