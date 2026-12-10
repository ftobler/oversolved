// A touch or pen long press is the app's right click. One hook serves every
// surface that has a menu, so its contract is pinned here: who may hold, what
// cancels the hold, and how the trailing click is kept from acting twice.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import { useEffect } from 'react'
import { useLongPress } from '@/hooks/useLongPress'
import { installPointerEventStub } from '@/testing/pointerEventStub'

installPointerEventStub('mouse')

function Harness({ onHold, pressIgnoreSelector, pressKey }: {
  onHold: (pos: [number, number]) => void
  pressIgnoreSelector?: string
  pressKey?: string
}) {
  const longPress = useLongPress({ onHold, pressIgnoreSelector })
  return (
    <div
      data-testid="target"
      data-held={longPress.heldKey ?? ''}
      onPointerDown={e => longPress.onPointerDown(e, undefined, pressKey)}
      onClick={() => { if (!longPress.suppressClick()) onHold([-1, -1]) }}
    >
      <span data-testid="chrome" />
    </div>
  )
}

function target(): HTMLElement {
  return document.querySelector('[data-testid="target"]') as HTMLElement
}

function press(el: Element, init: PointerEventInit = {}) {
  fireEvent.pointerDown(el, { bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, ...init })
}

function hold(ms = 350) {
  act(() => { vi.advanceTimersByTime(ms) })
}

function release(clientX = 20, clientY = 30, pointerId = 1) {
  fireEvent.pointerUp(window, { clientX, clientY, pointerId })
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useLongPress', () => {
  it('opens the menu at the release of a touch hold', () => {
    const onHold = vi.fn()
    render(<Harness onHold={onHold} />)

    press(target(), { pointerType: 'touch', clientX: 10, clientY: 12 })
    hold()
    release(24, 36)

    expect(onHold).toHaveBeenCalledTimes(1)
    expect(onHold).toHaveBeenCalledWith([24, 36])
  })

  it('treats a pen hold the same as a finger', () => {
    const onHold = vi.fn()
    render(<Harness onHold={onHold} />)

    press(target(), { pointerType: 'pen' })
    hold()
    release()

    expect(onHold).toHaveBeenCalledTimes(1)
  })

  it('leaves a mouse press to the native context menu', () => {
    const onHold = vi.fn()
    render(<Harness onHold={onHold} />)

    press(target(), { pointerType: 'mouse' })
    hold()
    release()

    expect(onHold).not.toHaveBeenCalled()
  })

  it('does not open on a short tap', () => {
    const onHold = vi.fn()
    render(<Harness onHold={onHold} />)

    press(target(), { pointerType: 'touch' })
    release()

    expect(onHold).not.toHaveBeenCalled()
  })

  it('cancels when the finger travels past the click tolerance', () => {
    const onHold = vi.fn()
    render(<Harness onHold={onHold} />)

    press(target(), { pointerType: 'touch', clientX: 10, clientY: 10 })
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 40, clientY: 10 })
    hold()
    release(40, 10)

    expect(onHold).not.toHaveBeenCalled()
  })

  it('still opens when the finger wobbles within the tolerance', () => {
    const onHold = vi.fn()
    render(<Harness onHold={onHold} />)

    press(target(), { pointerType: 'touch', clientX: 10, clientY: 10 })
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 12, clientY: 11 })
    hold()
    release(12, 11)

    expect(onHold).toHaveBeenCalledTimes(1)
  })

  it('cancels on pointercancel', () => {
    const onHold = vi.fn()
    render(<Harness onHold={onHold} />)

    press(target(), { pointerType: 'touch' })
    hold()
    fireEvent.pointerCancel(window, { pointerId: 1 })
    release()

    expect(onHold).not.toHaveBeenCalled()
  })

  it('cancels when the window loses focus before the release', () => {
    const onHold = vi.fn()
    render(<Harness onHold={onHold} />)

    press(target(), { pointerType: 'touch' })
    hold()
    fireEvent(window, new Event('blur'))
    release()

    expect(onHold).not.toHaveBeenCalled()
  })

  it('cancels when a second finger lands', () => {
    const onHold = vi.fn()
    render(<Harness onHold={onHold} />)

    press(target(), { pointerType: 'touch', pointerId: 1 })
    hold()
    fireEvent.pointerDown(window, { pointerType: 'touch', pointerId: 2, isPrimary: false, clientX: 60, clientY: 60 })
    release()

    expect(onHold).not.toHaveBeenCalled()
  })

  it('suppresses the click after a hold once, and only that click', () => {
    const onHold = vi.fn()
    render(<Harness onHold={onHold} />)

    press(target(), { pointerType: 'touch' })
    hold()
    release()
    expect(onHold).toHaveBeenCalledTimes(1)

    // The browser's click for the release lands in the same task as the pointer
    // up; the harness's click handler reports a suppression by staying silent.
    fireEvent.click(target())
    expect(onHold).toHaveBeenCalledTimes(1)
    hold(0)
    fireEvent.click(target())
    expect(onHold).toHaveBeenCalledTimes(2)
  })

  it('does not suppress the click of an ordinary tap', () => {
    const onHold = vi.fn()
    render(<Harness onHold={onHold} />)

    fireEvent.click(target())
    expect(onHold).toHaveBeenCalledTimes(1)
  })

  it('swallows the platform context menu during the hold only', () => {
    const onHold = vi.fn()
    render(<Harness onHold={onHold} />)

    press(target(), { pointerType: 'touch' })
    // A prevented event returns false from fireEvent.
    expect(fireEvent.contextMenu(target())).toBe(false)

    release()
    expect(fireEvent.contextMenu(target())).toBe(true)
  })

  it('drops a hold whose release never arrived rather than swallow later menus', () => {
    const onHold = vi.fn()
    render(<Harness onHold={onHold} />)

    press(target(), { pointerType: 'touch' })
    hold(2000)
    // A mouse right-click long after the lost release is not this hold's.
    expect(fireEvent.contextMenu(target())).toBe(true)

    // The stale run went with the event: its release opens nothing.
    release()
    expect(onHold).not.toHaveBeenCalled()
  })

  it('ignores a press inside the caller button cluster', () => {
    const onHold = vi.fn()
    render(<Harness onHold={onHold} pressIgnoreSelector="[data-testid='chrome']" />)

    press(document.querySelector('[data-testid="chrome"]')!, { pointerType: 'touch' })
    hold()
    release()

    expect(onHold).not.toHaveBeenCalled()
  })

  it('names the pressed row once its hold registers, and clears it on release', () => {
    render(<Harness onHold={vi.fn()} pressKey="row-3" />)
    const el = target()

    expect(el.dataset.held).toBe('')
    press(el, { pointerType: 'touch' })
    expect(el.dataset.held).toBe('')
    hold()
    expect(el.dataset.held).toBe('row-3')
    release()
    expect(el.dataset.held).toBe('')

    // A tap is never a hold, so it names nothing at any point.
    press(el, { pointerType: 'touch' })
    release()
    expect(el.dataset.held).toBe('')
  })

  it('reports an active hold before the release, and never after it', () => {    let gesture: { isHolding: () => boolean } | null = null
    function Probe({ publish }: { publish: (g: { isHolding: () => boolean }) => void }) {
      const longPress = useLongPress({ onHold: () => {} })
      useEffect(() => { publish(longPress) }, [longPress, publish])
      return <div data-testid="probe" onPointerDown={e => longPress.onPointerDown(e)} />
    }
    render(<Probe publish={g => { gesture = g }} />)

    press(document.querySelector('[data-testid="probe"]')!, { pointerType: 'touch' })
    expect(gesture!.isHolding()).toBe(false)
    hold()
    expect(gesture!.isHolding()).toBe(true)
    release()
    expect(gesture!.isHolding()).toBe(false)
  })

  it('cancels a hold whose surface unmounts', () => {
    const onHold = vi.fn()
    const view = render(<Harness onHold={onHold} />)

    press(target(), { pointerType: 'touch' })
    hold()
    view.unmount()
    release()

    expect(onHold).not.toHaveBeenCalled()
  })
})
