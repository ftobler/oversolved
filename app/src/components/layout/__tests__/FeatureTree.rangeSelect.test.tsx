// Shift+click in the feature tree selects the range from the list's anchor to
// the clicked row, in display order, and adds it to what was already selected.
// A second Shift+click from the same anchor re-spans; Shift never starts a
// reorder or a hold menu.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fireEvent, act } from '@testing-library/react'
import {
  makeCallbacks, renderSidebar, resetStores, setupRollbackStore as setupStore,
  layoutFeatureRows, pressRow, movePointer, releasePointer,
  builtInFeatures, sketchFeature, extrudeFeature, featureRow,
} from './sidebarTestHarness'
import { useEditorState } from '@/hooks/useEditorState'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import type { PartFeature } from '@/types/cad'

const features: PartFeature[] = [
  ...builtInFeatures,
  sketchFeature,
  extrudeFeature,
  { id: 'ex2', kind: 'extrude', extrude: { sketch: '$sk1', distance: 20, direction: 'normal' } },
]

// The row click is the store's own toggle in the app; the harness callbacks are
// spies, so point the plain click at the store to make the selection real.
function renderWithSelection() {
  return renderSidebar(makeCallbacks({
    onToggleSelect: id => useSketchEditorStore.getState().toggleNormalSelection(id),
  }))
}

function selection(): Set<string> {
  return useEditorState.getState().normalSelection
}

function click(id: string, shiftKey = false) {
  fireEvent.click(featureRow(id), { shiftKey })
}

beforeEach(() => {
  resetStores()
  setupStore(features, null)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('feature tree Shift+click range', () => {
  it('spans from the clicked anchor to the clicked row, inclusive', () => {
    renderWithSelection()
    click('sk1')  // the anchor
    click('ex2', true)

    // Built-ins sit before the authored rows, so the span covers the two
    // extrudes and the sketch between the anchor and the target.
    expect(selection()).toEqual(new Set(['@sk1', '@ex1', '@ex2']))
  })

  it('re-spans upward from the same anchor and replaces the old span', () => {
    renderWithSelection()
    click('sk1')
    click('ex2', true)  // @sk1..@ex2
    click('Origin', true)  // the anchor stays @sk1: Origin..@sk1

    expect(selection()).toEqual(new Set([
      '@builtin_origin', '@builtin_plane_top', '@builtin_plane_front', '@builtin_plane_right',
      '@sk1',
    ]))
  })

  it('takes the anchor from the first selected row when nothing was clicked yet', () => {
    renderWithSelection()
    // A plane picked in the viewport before the list was touched, then Shift
    // reaches down from it: the described "from first to current".
    act(() => { useSketchEditorStore.getState().addToNormalSelection('@builtin_plane_front') })
    click('ex1', true)

    expect(selection()).toEqual(new Set([
      '@builtin_plane_front', '@builtin_plane_right', '@sk1', '@ex1',
    ]))
  })

  it('counts hidden, suppressed and rolled-back rows in the span', () => {
    // The list still draws a suppressed row and the rows past the rollback
    // bar, so a range over them selects them like any other row.
    const all: PartFeature[] = [
      ...builtInFeatures,
      sketchFeature,
      extrudeFeature,
      { id: 'ex2', kind: 'extrude', suppressed: true, extrude: { sketch: '$sk1', distance: 20, direction: 'normal' } },
      { id: 'ex3', kind: 'extrude', extrude: { sketch: '$sk1', distance: 30, direction: 'normal' } },
    ]
    setupStore(all, 6)  // the bar sits before ex2, so ex2 and ex3 are rolled back
    renderWithSelection()
    click('sk1')
    click('ex3', true)

    expect(selection()).toEqual(new Set(['@sk1', '@ex1', '@ex2', '@ex3']))
    expect(featureRow('ex2')).toHaveClass('rolled-back')
  })

  it('falls back to the first selected row when the anchor row is gone', () => {
    // The row clicked last is deleted before the next Shift+click: a stale
    // anchor cannot span, so the first selected row becomes the anchor.
    const all: PartFeature[] = [
      ...features,
      { id: 'ex3', kind: 'extrude', extrude: { sketch: '$sk1', distance: 30, direction: 'normal' } },
    ]
    setupStore(all, null)
    renderWithSelection()
    act(() => { useSketchEditorStore.getState().addToNormalSelection('@ex1') })
    click('sk1')  // the anchor row, about to disappear
    act(() => {
      const remaining = all.filter(feature => feature.id !== 'sk1')
      usePartEditorStore.setState({
        features: remaining,
        visibleFeatures: new Set(remaining.map(feature => feature.id)),
      })
      useSketchEditorStore.getState().dropFromNormalSelection(['@sk1'])
    })

    click('ex3', true)

    // A span from @ex1 reaches @ex2; a stale anchor would add the target alone.
    expect(selection()).toEqual(new Set(['@ex1', '@ex2', '@ex3']))
  })

  it('acts as a plain click when the anchor row is gone and nothing is selected', () => {
    const all: PartFeature[] = [
      ...features,
      { id: 'ex3', kind: 'extrude', extrude: { sketch: '$sk1', distance: 30, direction: 'normal' } },
    ]
    setupStore(all, null)
    renderWithSelection()
    click('sk1')
    act(() => {
      const remaining = all.filter(feature => feature.id !== 'sk1')
      usePartEditorStore.setState({
        features: remaining,
        visibleFeatures: new Set(remaining.map(feature => feature.id)),
      })
      useSketchEditorStore.getState().dropFromNormalSelection(['@sk1'])
    })

    click('ex2', true)

    expect(selection()).toEqual(new Set(['@ex2']))
  })

  it('a plain click after a span ends the chain, so the next span starts there', () => {
    renderWithSelection()
    click('sk1')
    click('ex2', true)  // @sk1..@ex2
    click('ex1')  // toggles @ex1 off and moves the anchor
    expect(selection()).toEqual(new Set(['@sk1', '@ex2']))

    click('ex2', true)  // span @ex1..@ex2 adds both back
    expect(selection()).toEqual(new Set(['@sk1', '@ex1', '@ex2']))
  })
})

describe('feature tree Shift press stays out of the other gestures', () => {
  it('does not start a reorder when a Shift press moves', () => {
    const onMutation = vi.fn()
    renderSidebar(makeCallbacks({ onMutation }))
    layoutFeatureRows()

    pressRow(featureRow('ex1'), { clientY: 180, shiftKey: true })
    movePointer(100)
    releasePointer(100)

    expect(featureRow('ex1')).not.toHaveClass('dragging')
    expect(onMutation).not.toHaveBeenCalled()
  })

  it('does not open the hold menu on a Shift touch press', () => {
    vi.useFakeTimers()
    const onRightClick = vi.fn()
    renderSidebar(makeCallbacks({ onRightClick }))
    layoutFeatureRows()

    pressRow(featureRow('ex1'), { clientY: 180, pointerType: 'touch', shiftKey: true })
    act(() => { vi.advanceTimersByTime(350) })
    releasePointer(180)

    expect(onRightClick).not.toHaveBeenCalled()
    expect(featureRow('ex1')).not.toHaveClass('held')
  })
})
