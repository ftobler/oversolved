// A disabled button receives no pointer events in the browser, so the hover
// arrives on its parent. The layer reads the geometry for the labelled control
// the hit test skipped, which is how a greyed toolbar button still shows its
// tip; the tip is the action name, the same one an enabled button shows.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRef } from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import ToolbarButton from '@/components/Toolbar/ToolbarButton'
import { TooltipLayer } from '@/components/shared/TooltipLayer'
import { installPointerEventStub } from '@/testing/pointerEventStub'
import toolbarNgonIcon from '@/assets/icons/toolbar-ngon.svg'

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
        title="Mirror selection"
        icon=""
        onClick={() => {}}
        disabled={disabled}
      />
    </div>,
  )
}

describe('ToolbarButton disabled hint', () => {
  it('draws a disabled toolbar button in the styled tip, under its action name', () => {
    vi.useFakeTimers()
    renderToolbar(true)
    const button = screen.getByRole('button')

    fireEvent.pointerOver(button)
    act(() => { vi.advanceTimersByTime(300) })

    const tip = screen.getByRole('tooltip')
    expect(tip.textContent).toBe('Mirror selection')
    expect(button.hasAttribute('title')).toBe(false)
    fireEvent.pointerOut(button)
    expect(button.getAttribute('title')).toBe('Mirror selection')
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
      expect(screen.getByRole('tooltip').textContent).toBe('Mirror selection')
    } finally {
      delete (document as unknown as Record<string, unknown>).elementsFromPoint
    }
  })

  it('suppressTip removes the title but keeps the name and opens no hover tip', () => {
    vi.useFakeTimers()
    const ref = createRef<HTMLButtonElement>()
    render(
      <>
        <TooltipLayer />
        <ToolbarButton
          ref={ref}
          title="N-gon, 6 sides (regular polygon)"
          icon={toolbarNgonIcon}
          onClick={() => {}}
          suppressTip
        />
      </>,
    )
    const button = screen.getByRole('button', { name: 'N-gon, 6 sides (regular polygon)' })
    expect(button.hasAttribute('title')).toBe(false)
    expect(button).toHaveAttribute('data-tip-suppressed')
    expect(ref.current).toBe(button)

    fireEvent.pointerOver(button)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('turning suppressTip on an already hovered button drops the tip without restoring its title', async () => {
    vi.useFakeTimers()
    const { rerender } = render(
      <>
        <TooltipLayer />
        <ToolbarButton title="N-gon, 6 sides" icon={toolbarNgonIcon} onClick={() => {}} />
      </>,
    )
    const button = screen.getByRole('button', { name: 'N-gon, 6 sides' })
    fireEvent.pointerOver(button)
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.getByRole('tooltip').textContent).toContain('N-gon, 6 sides')

    await act(async () => {
      rerender(
        <>
          <TooltipLayer />
          <ToolbarButton title="N-gon, 6 sides" icon={toolbarNgonIcon} onClick={() => {}} suppressTip />
        </>,
      )
    })
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(button.hasAttribute('title')).toBe(false)
    fireEvent.pointerOver(button)
    act(() => { vi.advanceTimersByTime(500) })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})
