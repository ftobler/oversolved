// The tree row reads the kernel's sketch verdict through featureFailure: an
// underconstrained sketch is yellow (a build warning, never a failure) and an
// overconstrained one is red, the mark the tree used to hide for both. The
// mark is the badge on the row's icon; the label keeps its colour.
import { describe, it, expect, beforeEach } from 'vitest'
import { usePartEditorStore } from '@/stores/partEditorStore'
import {
  builtInFeatures, featureRow, renderSidebar, resetStores, setupEditingStore, sketchFeature,
} from './sidebarTestHarness'

beforeEach(() => {
  resetStores()
})

function renderWithSketchResult(result: Record<string, unknown>, suppressed = false) {
  const features = [...builtInFeatures, suppressed ? { ...sketchFeature, suppressed: true } : sketchFeature]
  setupEditingStore(features)
  usePartEditorStore.setState({ solveResults: { sk1: result } as never })
  renderSidebar()
  const row = featureRow('sk1')
  return {
    health: row.querySelector('.row-icon > .row-badge')?.getAttribute('aria-label') ?? null,
    name: row.querySelector('.feature-name') as HTMLElement,
  }
}

describe('FeatureTree sketch constraint mark', () => {
  it('marks an underconstrained sketch as a warning', () => {
    const { health, name } = renderWithSketchResult({
      status: 'underconstrained',
      dof: 4,
      solver_warning: 'Underconstrained: 4 degrees of freedom. Free: l1, l2, l3, l4.',
    })
    expect(health).toBe('Warning')
    expect(name.className).toBe('feature-name')
  })

  it('marks a needs_pick feature as a warning, not an error', () => {
    const { health, name } = renderWithSketchResult({
      status: 'needs_pick',
      solver_warning: 'boolean: pick the target part to join',
    })
    expect(health).toBe('Warning')
    expect(name.className).toBe('feature-name')
    expect(name.getAttribute('title')).toBe('boolean: pick the target part to join')
  })

  it('marks an overconstrained sketch as an error', () => {
    const { health, name } = renderWithSketchResult({ status: 'overconstrained' })
    expect(health).toBe('Error')
    expect(name.className).toBe('feature-name')
  })

  it('leaves a fully constrained sketch unmarked', () => {
    expect(renderWithSketchResult({ status: 'fully_constrained', dof: 0 }).health).toBeNull()
  })

  it('never badges a suppressed sketch, even over a stale warning', () => {
    // The solve skips a suppressed feature; a result left from before the
    // switch must not paint a health it no longer has.
    expect(renderWithSketchResult({ status: 'underconstrained', dof: 4 }, true).health).toBeNull()
  })
})
