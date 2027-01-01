// The assembly tree's solve-status marks: a failed part or mate badges its own
// row's icon and names the real cause, instead of the old hardcoded re-pick
// tooltip.

import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { AssemblyTree } from '@/components/layout/AssemblyTree'
import type { PartInstance, MateFeature, MateFeatureDef } from '@/types/cad'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import { mateSolveKey } from '@/utils/mateSolveKey'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'

function instance(handle: string): PartInstance {
  return { handle, doc_id: `doc-${handle}`, doc_rev: 1, transform: { ...IDENTITY_TRANSFORM }, visible: true }
}

const instances = [instance('hGood'), instance('hBad'), instance('hEmpty')]
const mates: MateFeature[] = [
  { id: 'm1', mate: { kind: 'fixed', label: 'Fixed 1', ref_a: { part: 'hGood', anchor: 'a1' }, ref_b: { part: 'hBad', anchor: 'b1' } } },
]

const noop = () => {}

function status(overrides: Partial<AssemblySolveStatus> = {}): AssemblySolveStatus {
  return {
    verdict: 'none', residualNorm: 0, rank: 0, dof: 0, iters: 0,
    mates: {}, parts: {},
    ...overrides,
  }
}

function renderTree(
  statusProp: AssemblySolveStatus,
  onRebindInstance: (handle: string) => void = noop,
  extra: {
    onRebuild?: () => void
    labelFor?: (handle: string) => string | undefined
    // The mate list is overridable so a case can render an unpicked mate beside
    // the shared picked one; omitted, the shared list stands.
    mates?: MateFeature[]
  } = {},
) {
  return render(
    <AssemblyTree
      instances={instances}
      builtins={[]}
      mates={extra.mates ?? mates}
      status={statusProp}
      onRebuild={extra.onRebuild}
      labelFor={extra.labelFor ?? (handle => ({ hGood: 'Good', hBad: 'Bad', hEmpty: 'Empty' })[handle])}
      onOpenPartNewTab={noop}
      onDuplicateInstance={noop}
      onAlignInstance={noop}
      onDeleteInstance={noop}
      onToggleVisible={noop}
      onSetVisible={noop}
      onToggleFixed={noop}
      onToggleBuiltinVisible={noop}
      onEditInstance={noop}
      onRebindInstance={onRebindInstance}
      onCommitInstance={noop}
      onCancelInstance={noop}
      onCommitMate={noop}
      onCancelMate={noop}
      onDeleteMate={noop}
      onRequestRenameMate={noop}
    />
  )
}

function rowByName(container: HTMLElement, name: string): HTMLElement {
  const span = [...container.querySelectorAll('.feature-name')].find(n => n.textContent === name)
  if (!span) throw new Error(`row not found: ${name}`)
  return span.closest('.feature-item') as HTMLElement
}

function nameByName(container: HTMLElement, name: string): HTMLElement {
  const span = [...container.querySelectorAll('.feature-name')].find(n => n.textContent === name)
  if (!span) throw new Error(`name not found: ${name}`)
  return span as HTMLElement
}

// The row's health as its icon badge announces it: 'Error', 'Warning' or null.
function healthOf(container: HTMLElement, name: string): string | null {
  const badge = rowByName(container, name).querySelector('.feature-item-title > .row-icon > .row-badge')
  return badge?.getAttribute('aria-label') ?? null
}

describe('AssemblyTree solve-status marks', () => {
  it('badges only the failed part row and puts its message on the name', () => {
    const { container } = renderTree(status({
      parts: { hBad: { failed: true, error: 'part doc not found: hBad' } },
    }))

    const badRow = rowByName(container, 'Bad')
    expect(healthOf(container, 'Bad')).toBe('Error')
    // The label keeps its colour: the badge is the only status cue.
    expect(nameByName(container, 'Bad').className).toBe('feature-name')
    expect(nameByName(container, 'Bad').getAttribute('title')).toBe('part doc not found: hBad')
    expect(badRow.getAttribute('title')).toBeNull()

    expect(healthOf(container, 'Good')).toBeNull()
    expect(nameByName(container, 'Good').getAttribute('title')).toBeNull()
  })

  it('names an unsupported mate kind instead of the re-pick text', () => {
    const { container } = renderTree(status({
      mates: { m1: { stale: true, error: "unsupported mate kind 'worm_gear'" } },
    }))

    const name = nameByName(container, 'Fixed 1')
    const title = name.getAttribute('title') ?? ''
    expect(title).toContain('unsupported mate kind')
    expect(title).not.toContain('re-pick')
    expect(healthOf(container, 'Fixed 1')).toBe('Error')
    expect(rowByName(container, 'Fixed 1').getAttribute('title')).toBeNull()
  })

  it('badges a stale mate through the shared row badge, not a second red', () => {
    const { container } = renderTree(status({
      mates: { m1: { stale: true, staleRefs: ['ref_b'] } },
    }))

    const name = nameByName(container, 'Fixed 1')
    expect(healthOf(container, 'Fixed 1')).toBe('Error')
    expect(name.className).toBe('feature-name')
    expect(name.getAttribute('title')).toContain('re-pick')
  })

  it('does not badge a mate when the stale result was solved for an older reference', () => {
    const oldMate: MateFeatureDef = {
      kind: 'fixed',
      label: 'Fixed 1',
      ref_a: { part: 'hGood', anchor: 'a1' },
      ref_b: { part: '', anchor: '' },
    }
    const { container } = renderTree(status({
      mates: {
        m1: {
          solvedKey: mateSolveKey(oldMate),
          stale: true,
          staleRefs: ['ref_b'],
        },
      },
    }))
    expect(healthOf(container, 'Fixed 1')).toBeNull()
    expect(nameByName(container, 'Fixed 1').getAttribute('title')).toBeNull()
  })

  it('marks a mate with no picks as incomplete on its name', () => {
    const unpicked: MateFeature[] = [{
      id: 'm2',
      mate: { kind: 'fixed', label: 'Unpicked', ref_a: { part: '', anchor: '' }, ref_b: { part: '', anchor: '' } },
    }]
    const { container } = renderTree(status(), noop, { mates: unpicked })

    const name = nameByName(container, 'Unpicked')
    expect(healthOf(container, 'Unpicked')).toBe('Error')
    expect(name.getAttribute('title')).toBe('Pick both references.')
  })

  it('offers Replace part on a failed and on a healthy row and opens the picker directly', () => {
    const onRebindInstance = vi.fn()
    const failed = renderTree(
      status({ parts: { hBad: { failed: true, error: 'part doc not found: hBad' } } }),
      onRebindInstance,
    )
    fireEvent.click(rowByName(failed.container, 'Bad').querySelector('[aria-label="Part options"]')!)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Replace part' }))
    expect(onRebindInstance).toHaveBeenCalledWith('hBad')
    failed.unmount()

    const healthy = renderTree(status(), onRebindInstance)
    fireEvent.click(rowByName(healthy.container, 'Good').querySelector('[aria-label="Part options"]')!)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Replace part' }))
    expect(onRebindInstance).toHaveBeenLastCalledWith('hGood')
  })

  it('names a failed referenced part rather than telling the user to re-pick', () => {
    const { container } = renderTree(status({
      mates: { m1: { stale: true, staleRefs: ['ref_b'] } },
      parts: { hBad: { failed: true, error: 'part doc not found: hBad' } },
    }))

    const name = nameByName(container, 'Fixed 1')
    expect(name.getAttribute('title')).toBe('The referenced part failed to load.')
  })

  it('gives a part that can still move the blue free dot and names its freedom', () => {
    const { container } = renderTree(status({
      freeDof: { hGood: 2, hBad: 0 },
    }))
    const badge = rowByName(container, 'Good').querySelector('.row-icon > .row-badge')
    expect(badge?.className).toBe('row-badge row-badge--free')
    expect(healthOf(container, 'Good')).toBe('Free')
    expect(nameByName(container, 'Good').getAttribute('title')).toBe('Free to move: 2 degrees of freedom.')
    // A fully held part and an unmeasured one carry no dot.
    expect(healthOf(container, 'Bad')).toBeNull()
    expect(healthOf(container, 'Empty')).toBeNull()
  })

  it('keeps the error dot on a failed part the solve also measured as free', () => {
    const { container } = renderTree(status({
      freeDof: { hBad: 6 },
      parts: { hBad: { failed: true, error: 'part doc not found: hBad' } },
    }))
    expect(healthOf(container, 'Bad')).toBe('Error')
  })

  it('badges an instance with no solid body and keeps its Replace part repair', () => {
    const { container } = renderTree(status({
      parts: { hEmpty: { failed: false, empty: true, error: 'The part has no solid body.' } },
    }))

    const row = rowByName(container, 'Empty')
    const name = nameByName(container, 'Empty')
    expect(healthOf(container, 'Empty')).toBe('Error')
    // The cause rides the name span, as the part editor does; the row stays bare.
    expect(name.getAttribute('title')).toBe('The part has no solid body.')
    expect(row.getAttribute('title')).toBeNull()

    fireEvent.click(row.querySelector('[aria-label="Part options"]')!)
    expect(screen.getByRole('menuitem', { name: 'Replace part' })).toBeInTheDocument()
  })

  it('marks every mate named by an overconstrained verdict and renders no banner', () => {
    const overMates: MateFeature[] = [
      ...mates,
      { id: 'm3', mate: { kind: 'fixed', label: 'Fixed 2', ref_a: { part: 'hGood', anchor: 'a2' }, ref_b: { part: 'hEmpty', anchor: 'b2' } } },
    ]
    // Both named mates have no failing residual of their own, so the verdict
    // itself has to badge them: the toast is transient and the banner is gone.
    const over = renderTree(
      status({ verdict: 'overconstrained', mates: { m1: { stale: false }, m3: { stale: false } } }),
      noop,
      { mates: overMates },
    )
    expect(over.container.querySelector('.assembly-verdict')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByText(/^Assembly$/)).toBeNull()
    expect(healthOf(over.container, 'Fixed 1')).toBe('Error')
    expect(nameByName(over.container, 'Fixed 1').getAttribute('title')).toBe('This mate conflicts with: Fixed 2.')
    expect(healthOf(over.container, 'Fixed 2')).toBe('Error')
    expect(nameByName(over.container, 'Fixed 2').getAttribute('title')).toBe('This mate conflicts with: Fixed 1.')
    over.unmount()

    const under = renderTree(status({ verdict: 'underconstrained', dof: 3 }))
    // Informational: the viewport's DOF readout says how much freedom is left.
    expect(under.container.querySelector('.assembly-verdict')).toBeNull()
  })

  it('renders no banner for a fully constrained or trivial verdict', () => {
    expect(renderTree(status()).container.querySelector('.assembly-verdict')).toBeNull()
    expect(renderTree(status({ verdict: 'fully_constrained' })).container.querySelector('.assembly-verdict')).toBeNull()
  })

  it('shows the rebuild button label from the last solve timing', () => {
    const withTimings = renderTree(
      status({ timings: { parts: { hGood: 4, hBad: 1 }, cached: ['hGood'], mates: 2 } }),
      noop,
      { onRebuild: noop, labelFor: handle => (handle === 'hGood' ? 'Bracket' : undefined) },
    )
    expect(withTimings.container.querySelector('.rebuild-time-label')?.textContent).toBe('7ms')

    // A status with no timing table (an old worker, a failed solve) leaves the
    // header bare, which is the pre-feature behaviour.
    const untimed = renderTree(status(), noop, { onRebuild: noop })
    expect(untimed.container.querySelector('.rebuild-time-label')).toBeNull()
  })
})
