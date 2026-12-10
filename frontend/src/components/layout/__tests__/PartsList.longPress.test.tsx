// A Parts row has no reorder, so its hold is purely the row's menu: the same
// parts board the dots button and the right-click open. A short tap still
// selects, and the release click of a hold must not select on top of the menu.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent } from '@testing-library/react'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { makeCallbacks, renderSidebar, resetStores } from './sidebarTestHarness'

function seedParts() {
  usePartEditorStore.setState({
    doc: { version: 1, kind: 'part', features: [] },
    parts: { body_ex1: { id: 'body_ex1', created_by: 'ex1', modified_by: [] } },
    partLabels: { body_ex1: 'Ex One' },
    visibleParts: new Set(['body_ex1']),
  })
}

function row(container: HTMLElement): HTMLElement {
  return container.querySelector('.part-item') as HTMLElement
}

function press(el: Element, init: PointerEventInit = {}) {
  fireEvent.pointerDown(el, {
    bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'touch', ...init,
  })
}

function hold(ms = 350) {
  act(() => { vi.advanceTimersByTime(ms) })
}

beforeEach(() => {
  resetStores()
  seedParts()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('PartsList long press', () => {
  it('opens the parts board on a hold released in place', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    const { container } = renderSidebar(callbacks)

    press(row(container), { clientX: 30, clientY: 90 })
    hold()
    // The held accent is the cue that the hold registered.
    expect(row(container)).toHaveClass('held')
    fireEvent.pointerUp(window, { clientX: 30, clientY: 90, pointerId: 1 })

    expect(onRightClick).toHaveBeenCalledTimes(1)
    expect(onRightClick).toHaveBeenCalledWith([30, 90], 'body:body_ex1', 'parts')
    expect(row(container)).not.toHaveClass('held')
  })

  it('opens the same surface a right-click opens', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    const { container } = renderSidebar(callbacks)

    fireEvent.contextMenu(row(container), { clientX: 30, clientY: 90 })
    const fromRightClick = onRightClick.mock.calls[0]

    press(row(container), { clientX: 30, clientY: 90 })
    hold()
    fireEvent.pointerUp(window, { clientX: 30, clientY: 90, pointerId: 1 })

    expect(onRightClick.mock.calls[1]).toEqual(fromRightClick)
  })

  it('opens nothing when the hold travels', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    const { container } = renderSidebar(callbacks)

    press(row(container), { clientX: 30, clientY: 90 })
    fireEvent.pointerMove(window, { clientX: 30, clientY: 160, pointerId: 1 })
    hold()
    fireEvent.pointerUp(window, { clientX: 30, clientY: 160, pointerId: 1 })

    expect(onRightClick).not.toHaveBeenCalled()
  })

  it('leaves a short tap as a select', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    const { container } = renderSidebar(callbacks)

    press(row(container), { clientX: 30, clientY: 90 })
    fireEvent.pointerUp(window, { clientX: 30, clientY: 90, pointerId: 1 })
    fireEvent.click(row(container))

    expect(callbacks.onToggleSelect).toHaveBeenCalledWith('@body_ex1')
    expect(onRightClick).not.toHaveBeenCalled()
  })

  it('keeps the hold release click from selecting the row too', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    const { container } = renderSidebar(callbacks)

    press(row(container), { clientX: 30, clientY: 90 })
    hold()
    fireEvent.pointerUp(window, { clientX: 30, clientY: 90, pointerId: 1 })
    fireEvent.click(row(container))

    expect(onRightClick).toHaveBeenCalledTimes(1)
    expect(callbacks.onToggleSelect).not.toHaveBeenCalled()
  })

  it('cancels the hold when a second finger lands', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    const { container } = renderSidebar(callbacks)

    press(row(container), { clientX: 30, clientY: 90 })
    hold()
    fireEvent.pointerDown(window, {
      pointerType: 'touch', pointerId: 2, isPrimary: false, button: 0, clientX: 90, clientY: 160,
    })
    fireEvent.pointerUp(window, { clientX: 30, clientY: 90, pointerId: 1 })

    expect(onRightClick).not.toHaveBeenCalled()
  })

  it('swallows the platform context menu during the hold', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    const { container } = renderSidebar(callbacks)

    press(row(container), { clientX: 30, clientY: 90 })
    hold()
    expect(fireEvent.contextMenu(row(container))).toBe(false)
    fireEvent.pointerUp(window, { clientX: 30, clientY: 90, pointerId: 1 })

    expect(onRightClick).toHaveBeenCalledTimes(1)
  })

  it('leaves a hold on the row buttons to the button', () => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    const { container } = renderSidebar(callbacks)

    press(container.querySelector('.part-context-btn')!, { clientX: 30, clientY: 90 })
    hold()
    fireEvent.pointerUp(window, { clientX: 30, clientY: 90, pointerId: 1 })

    expect(onRightClick).not.toHaveBeenCalled()
  })
})
