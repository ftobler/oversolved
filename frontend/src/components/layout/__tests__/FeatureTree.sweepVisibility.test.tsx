// A sweep is build history: the body it made is shown from the Parts card, so
// the row has no eye under the reference-only visibility rule. The reference
// rows keep theirs, and a hidden reference row still dims. This replaced the
// 2026-11-08 test that hid a solid through the tree.
import { describe, it, expect, beforeEach } from 'vitest'
import type { PartFeature } from '@/types/cad'
import { usePartEditorStore } from '@/stores/partEditorStore'
import {
  builtInFeatures, renderSidebar, resetStores, setupEditingStore as setupStore, featureRow,
} from './sidebarTestHarness'

const sweepFeature: PartFeature = {
  id: 'sw1',
  kind: 'sweep',
  sweep: { sketch: '$sk1', path: '$hx1' },
}

const sketchFeature: PartFeature = { id: 'sk1', kind: 'sketch' }

beforeEach(() => {
  resetStores()
})

describe('FeatureTree solid and reference visibility', () => {
  it('leaves the sweep row no eye, only the alignment placeholder', () => {
    setupStore([...builtInFeatures, sweepFeature], null)
    renderSidebar()

    const row = featureRow('sw1')
    expect(row.querySelector('.feature-visibility-btn')).toBeNull()
    expect(row.querySelector('.feature-visibility-placeholder')).not.toBeNull()
  })

  it('still dims a hidden sketch row', () => {
    setupStore([...builtInFeatures, sketchFeature], null)
    const visible = usePartEditorStore.getState().visibleFeatures
    usePartEditorStore.setState({ visibleFeatures: new Set([...visible].filter(id => id !== 'sk1')) })
    renderSidebar()

    expect(featureRow('sk1').classList.contains('invisible')).toBe(true)
  })
})
