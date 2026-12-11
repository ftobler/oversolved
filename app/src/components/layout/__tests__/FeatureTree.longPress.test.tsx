// A touch or pen long press on a feature row is the row's right click. A row
// that can reorder resolves the conflict in one gesture: the hold lifts it, so
// the row's menu opens only when it is released where it started; travelling to
// another slot is the reorder and opens nothing. Rows that cannot reorder (a
// built-in, the row being edited) take the same hold from the shared helper.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent } from '@testing-library/react'
import {
  builtInFeatures, featureRow, layoutFeatureRows, makeCallbacks, movePointer,
  pressRow, releasePointer, renderSidebar, resetStores,
  setupEditingStore, setupRollbackStore,
} from './sidebarTestHarness'
import type { PartFeature } from '@/types/cad'

const sketch: PartFeature = { id: 'sk1', kind: 'sketch' }
function extrude(id: string): PartFeature {
  return { id, kind: 'extrude', extrude: { sketch: '$sk1', distance: 10, direction: 'normal' } }
}
const features = [...builtInFeatures, sketch, extrude('ex1'), extrude('ex2')]

function row(id: string): HTMLElement {
  return featureRow(id)
}

function hold(ms = 350) {
  act(() => { vi.advanceTimersByTime(ms) })
}

// The browser's click for the release, dispatched the way jsdom would after a
// pointer up: the surface's own click handler decides whether it selects.
function click(el: Element) {
  fireEvent.click(el)
}

beforeEach(() => {
  resetStores()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('FeatureTree long press', () => {
  it('opens the reorderable row menu on a hold released in place', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    setupRollbackStore(features, null)
    renderSidebar(callbacks)
    layoutFeatureRows()

    pressRow(row('ex1'), { clientY: 220, pointerType: 'touch' })
    hold()
    // The lifted row is the cue that the hold registered as the row's grab.
    expect(row('ex1')).toHaveClass('dragging')

    act(() => { releasePointer(220, 0) })
    expect(onRightClick).toHaveBeenCalledTimes(1)
    expect(onRightClick).toHaveBeenCalledWith([0, 220], 'ex1', 'tree')
  })

  it('opens the same board a right-click opens', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    setupRollbackStore(features, null)
    renderSidebar(callbacks)
    layoutFeatureRows()

    fireEvent.contextMenu(row('ex1'), { clientX: 0, clientY: 220 })
    const fromRightClick = onRightClick.mock.calls[0]

    pressRow(row('ex1'), { clientY: 220, pointerType: 'touch' })
    hold()
    act(() => { releasePointer(220, 0) })

    const fromHold = onRightClick.mock.calls[1]
    expect(fromHold.slice(1)).toEqual(fromRightClick.slice(1))
  })

  it('reorders on a hold that travels, and opens nothing', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    setupRollbackStore(features, null)
    renderSidebar(callbacks)
    layoutFeatureRows()

    pressRow(row('ex2'), { clientY: 260, pointerType: 'touch' })
    hold()
    movePointer(180)
    releasePointer(180)

    expect(callbacks.onMutation).toHaveBeenCalledTimes(1)
    expect(callbacks.onMutation).toHaveBeenCalledWith(expect.objectContaining({
      type: 'reorder_features',
      featureId: 'ex2',
    }))
    expect(onRightClick).not.toHaveBeenCalled()
  })

  it('leaves a short tap as a select', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    setupRollbackStore(features, null)
    renderSidebar(callbacks)
    layoutFeatureRows()

    pressRow(row('ex1'), { clientY: 220, pointerType: 'touch' })
    releasePointer(220)
    click(row('ex1'))

    expect(callbacks.onToggleSelect).toHaveBeenCalledWith('@ex1')
    expect(onRightClick).not.toHaveBeenCalled()
  })

  it('keeps the hold release click from also selecting the row', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    setupRollbackStore(features, null)
    renderSidebar(callbacks)
    layoutFeatureRows()

    pressRow(row('ex1'), { clientY: 220, pointerType: 'touch' })
    hold()
    releasePointer(220)
    click(row('ex1'))

    expect(onRightClick).toHaveBeenCalledTimes(1)
    expect(callbacks.onToggleSelect).not.toHaveBeenCalled()
  })

  it('cancels the hold when a second finger lands', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    setupRollbackStore(features, null)
    renderSidebar(callbacks)
    layoutFeatureRows()

    pressRow(row('ex1'), { clientY: 220, pointerType: 'touch' })
    hold()
    fireEvent.pointerDown(window, {
      pointerType: 'touch', pointerId: 2, isPrimary: false, button: 0, clientX: 60, clientY: 300,
    })
    releasePointer(220)

    expect(onRightClick).not.toHaveBeenCalled()
  })

  it('swallows the platform context menu during the hold', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    setupRollbackStore(features, null)
    renderSidebar(callbacks)
    layoutFeatureRows()

    pressRow(row('ex1'), { clientY: 220, pointerType: 'touch' })
    hold()
    // A prevented event returns false, and no second board may open from it.
    expect(fireEvent.contextMenu(row('ex1'))).toBe(false)
    releasePointer(220)

    expect(onRightClick).toHaveBeenCalledTimes(1)
  })

  it('opens a built-in row menu, which cannot reorder', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    setupRollbackStore(features, null)
    renderSidebar(callbacks)
    layoutFeatureRows()

    pressRow(row('Front'), { clientY: 60, pointerType: 'touch' })
    hold()
    // A row that cannot be grabbed never lifts, so its hold shows the shared
    // held accent instead: the cue that the hold registered.
    expect(row('Front')).toHaveClass('held')
    expect(row('Front')).not.toHaveClass('dragging')
    releasePointer(60)
    expect(row('Front')).not.toHaveClass('held')

    expect(onRightClick).toHaveBeenCalledWith([0, 60], 'Front', 'tree')
  })

  it('opens the edited row menu, which the grab refuses', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    setupEditingStore(features, 'sk1')
    renderSidebar(callbacks)
    layoutFeatureRows()

    pressRow(row('sk1'), { clientY: 180, pointerType: 'touch' })
    hold()
    expect(row('sk1')).toHaveClass('held')
    releasePointer(180)

    expect(onRightClick).toHaveBeenCalledWith([0, 180], 'sk1', 'tree')
  })

  it('leaves a mouse press to the native context menu', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    setupRollbackStore(features, null)
    renderSidebar(callbacks)
    layoutFeatureRows()

    pressRow(row('ex1'), { clientY: 220, pointerType: 'mouse' })
    hold()
    releasePointer(220)

    expect(onRightClick).not.toHaveBeenCalled()
  })
})
