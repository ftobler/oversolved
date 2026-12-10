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

// A legacy hidden flag on a solid is inert even when the row is suppressed: no
// body and no dimming. The same flag on a reference row still dims it.
const staleSuppressedExtrude: PartFeature = {
  id: 'ex1',
  kind: 'extrude',
  extrude: { sketch: '$sk1', distance: 10 },
  suppressed: true,
  visible: false,
}
const staleSuppressedSketch: PartFeature = {
  id: 'sk1',
  kind: 'sketch',
  suppressed: true,
  visible: false,
}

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

  it('leaves a suppressed solid with a stale visible flag undimmed', () => {
    setupStore([...builtInFeatures, staleSuppressedExtrude], null)
    renderSidebar()

    expect(featureRow('ex1').classList.contains('invisible')).toBe(false)
  })

  it('still dims a suppressed reference row carrying the same flag', () => {
    setupStore([...builtInFeatures, staleSuppressedSketch], null)
    renderSidebar()

    expect(featureRow('sk1').classList.contains('invisible')).toBe(true)
  })
})
