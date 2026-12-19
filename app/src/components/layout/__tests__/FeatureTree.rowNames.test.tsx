// The tree row and the rebuild timing popover name a feature the same way. The
// popover reads featureRowName now; this mounts the tree so a rule that drifts
// back to its own spelling fails here, not only in the pure helper.
import { describe, it, expect, beforeEach } from 'vitest'
import type { PartFeature } from '@/types/cad'
import { featureRowName } from '@/utils/core/displayNames'
import { featureTimingRows } from '@/components/rebuild/timingRows'
import { usePartEditorStore } from '@/stores/partEditorStore'
import {
  builtInFeatures, featureRow, renderSidebar, resetStores, setupEditingStore,
} from './sidebarTestHarness'

const features: PartFeature[] = [
  ...builtInFeatures,
  { id: 'sk1', kind: 'sketch', label: 'Base profile' },
  { id: 'ex1', kind: 'extrude', extrude: { sketch: [] } },
  { id: 'ex2', kind: 'extrude', extrude: { sketch: [] } },
  { id: 'sw1', kind: 'sweep', label: 'Sweep', sweep: { sketch: [], path: [] } },
  { id: 'v1', kind: 'variable', label: 'width', variable: { expression: '20' } },
  { id: 'v2', kind: 'variable', variable: { expression: '3' } },
]

const timings = { Origin: 0.1, Top: 0.1, sk1: 2, ex1: 1, ex2: 1, sw1: 1, v1: 0.5, v2: 0.5 }

function rowName(id: string): string | null {
  return featureRow(id).querySelector('.feature-name')?.textContent ?? null
}

beforeEach(() => {
  resetStores()
})

describe('feature tree row names', () => {
  it('shows exactly the name the rebuild timing row reads', () => {
    setupEditingStore(features)
    usePartEditorStore.setState({ featureTimings: timings })
    renderSidebar()
    const rows = featureTimingRows(timings, features)
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      const feature = features.find(candidate => candidate.id === row.id)
      if (feature === undefined) throw new Error(`no feature fixture for ${row.id}`)
      expect(rowName(row.id), row.id).toBe(featureRowName(feature, features))
      expect(rowName(row.id), row.id).toBe(row.label)
    }
  })

  it('tells two unlabelled features of one kind apart, the original confusion', () => {
    setupEditingStore(features)
    renderSidebar()
    expect(rowName('ex1')).toBe('extrude 1')
    expect(rowName('ex2')).toBe('extrude 2')
    // No solved value in this fixture, so the variable row is its own label.
    expect(rowName('v1')).toBe('width')
    expect(rowName('v2')).toBe('expression 2')
    expect(document.querySelector('.feature-item .icon[aria-label="expression"]')).not.toBeNull()
    expect(rowName('Origin')).toBe('Origin')
  })
})
