// A disabled button receives no pointer events in the browser, so the hover
// arrives on its parent. The layer reads the geometry for the labelled control
// the hit test skipped, which is how a greyed toolbar button still says why it
// is greyed out (toolButtonState appends the reason to the title).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import ToolbarButton from '@/components/Toolbar/ToolbarButton'
import { TooltipLayer } from '@/components/shared/TooltipLayer'
import { installPointerEventStub } from '@/testing/pointerEventStub'

// jsdom has no PointerEvent, and a plain Event drops the coordinates the
// geometry fallback reads.
installPointerEventStub('mouse')

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function renderToolbar(disabled: boolean) {
  return render(
    <div className="editor-toolbar">
      <TooltipLayer />
      <ToolbarButton
        title="Mirror selection: select geometry first"
        icon=""
        onClick={() => {}}
        disabled={disabled}
      />
    </div>,
  )
}

describe('ToolbarButton disabled hint', () => {
  it('draws a disabled toolbar button in the styled tip, with its disabled reason', () => {
    vi.useFakeTimers()
    renderToolbar(true)
    const button = screen.getByRole('button')

    fireEvent.pointerOver(button)
    act(() => { vi.advanceTimersByTime(300) })

    const tip = screen.getByRole('tooltip')
    expect(tip.textContent).toBe('Mirror selection: select geometry first')
    expect(button.hasAttribute('title')).toBe(false)
    fireEvent.pointerOut(button)
    expect(button.getAttribute('title')).toBe('Mirror selection: select geometry first')
  })

  // The browser case: the event targets the toolbar because the disabled
  // button cannot be one, so the layer has to find the button by geometry.
  it('finds the disabled button when the browser targets its parent', () => {
    vi.useFakeTimers()
    const { container } = renderToolbar(true)
    const toolbar = container.querySelector('.editor-toolbar') as HTMLElement
    const button = screen.getByRole('button')

    const fromPoint = vi.fn(() => [button, toolbar])
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: fromPoint })
    try {
      fireEvent.pointerOver(toolbar, { clientX: 12, clientY: 12 })
      act(() => { vi.advanceTimersByTime(300) })

      expect(fromPoint).toHaveBeenCalledWith(12, 12)
      expect(screen.getByRole('tooltip').textContent).toBe('Mirror selection: select geometry first')
    } finally {
      delete (document as unknown as Record<string, unknown>).elementsFromPoint
    }
  })
})
