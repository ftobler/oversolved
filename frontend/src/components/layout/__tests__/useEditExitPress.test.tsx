// The exit press holds focus only for the open editor's own field. That hold
// is what moves the draft commit from mousedown into the click, where it can
// be owned by the exit. Any field elsewhere on the page keeps the browser's
// normal focus move, because that blur is the commit.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { useEditExitPress } from '@/components/layout/useEditExitPress'

function ExitControl({ onExit }: { onExit: () => void }) {
  const press = useEditExitPress(onExit)
  return <button className="feature-ok-btn" {...press}>OK</button>
}

function exitButton(): HTMLElement {
  return document.querySelector('.feature-ok-btn') as HTMLElement
}

// jsdom has no default action for a press, so the returned boolean is the one
// observable fact: false when the handler cancelled the browser's focus move.
function pressPointerDown(el: Element): boolean {
  return fireEvent(el, new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))
}

describe('the exit press focus hold', () => {
  it('holds a focused field inside the panel: pointerdown is prevented and focus stays', () => {
    const onExit = vi.fn()
    render(
      <div className="feature-edit-panel">
        <input aria-label="inside" />
        <ExitControl onExit={onExit} />
      </div>,
    )
    const field = screen.getByLabelText('inside')
    act(() => { field.focus() })

    expect(pressPointerDown(exitButton())).toBe(false)

    expect(document.activeElement).toBe(field)
  })

  it('leaves a focused field outside the editor alone: pointerdown is not prevented', () => {
    const onExit = vi.fn()
    render(
      <div>
        <input aria-label="outside" />
        <div className="feature-edit-panel">
          <ExitControl onExit={onExit} />
        </div>
      </div>,
    )
    const field = screen.getByLabelText('outside')
    const button = exitButton()
    act(() => { field.focus() })

    expect(pressPointerDown(button)).toBe(true)

    // jsdom performs no default action, so the test performs the focus move the
    // browser makes once the handler declined to cancel it.
    act(() => { button.focus() })
    expect(document.activeElement).toBe(button)
  })

  it('prevents mousedown as well, the load-bearing half for a browser that ignores the pointerdown cancel', () => {
    render(
      <div className="feature-edit-panel">
        <input aria-label="inside" />
        <ExitControl onExit={vi.fn()} />
      </div>,
    )
    const field = screen.getByLabelText('inside')
    act(() => { field.focus() })

    expect(fireEvent.mouseDown(exitButton())).toBe(false)

    expect(document.activeElement).toBe(field)
  })
})
