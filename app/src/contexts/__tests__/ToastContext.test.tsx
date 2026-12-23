import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act, within } from '@testing-library/react'
import { memo, useEffect } from 'react'
import { ToastProvider, useNotify, useToast, type ToastApi } from '@/contexts/ToastContext'
import { iconMaskSrc } from '@/components/shared/iconMask'
import closeIcon from '@/assets/icons/dialog-cancel.svg'
import errorIcon from '@/assets/icons/status-error.svg'
import warningIcon from '@/assets/icons/status-warning.svg'
import infoIcon from '@/assets/icons/status-info.svg'
import successIcon from '@/assets/icons/status-success.svg'
import { installPointerEventStub } from '@/testing/pointerEventStub'

// jsdom has no PointerEvent, and a plain Event drops the pointer type and the
// coordinates the hover pause decides on.
installPointerEventStub('mouse')

// The one transient-message surface: named functions, a three-toast stack,
// hover pause, dedupe/restart, sticky toasts and the two live-region roles.

let api: ToastApi | null = null

function Capture() {
  const toast = useToast()
  // Assign in an effect, not during render: the test reads the api after the
  // render flushes, and render must stay side-effect free.
  useEffect(() => { api = toast }, [toast])
  return null
}

function mount() {
  render(
    <ToastProvider>
      <Capture />
    </ToastProvider>,
  )
}

async function fire(fn: (toast: ToastApi) => void) {
  await act(async () => {
    fn(api as ToastApi)
  })
}

const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('ToastContext', () => {
  it('reject renders one role="alert" toast with the message', async () => {
    mount()
    await fire(toast => toast.reject('Cannot apply Tangent: pick a line and an arc.'))

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Cannot apply Tangent: pick a line and an arc.')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByTestId('toast-stack')).toContainElement(alert)
  })

  it('succeed, info and warn render role="status"', async () => {
    mount()
    await fire(toast => toast.succeed('Document unit set to inch.'))
    expect(screen.getByRole('status')).toHaveTextContent('Document unit set to inch.')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('renders the optional detail as a second line, with no title', async () => {
    mount()
    await fire(toast => toast.reject('Could not load the workspace.', { detail: 'QuotaExceededError' }))
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Could not load the workspace.')
    expect(alert).toHaveTextContent('QuotaExceededError')
  })

  it('does not re-render a memoized consumer when only the toast stack changes', async () => {
    // useContext forces a re-render on any consumer whenever the provider hands
    // out a NEW value object. A memoized consumer that never re-renders across
    // a notify() call is direct proof the API object kept its identity even
    // though the toast state changed underneath it.
    let renderCount = 0
    const Consumer = memo(function Consumer() {
      const toast = useToast()
      renderCount++
      return <button data-testid="fire" onClick={() => toast.info('hi there')}>fire</button>
    })

    render(
      <ToastProvider>
        <Consumer />
      </ToastProvider>,
    )
    expect(renderCount).toBe(1)

    await act(async () => {
      fireEvent.click(screen.getByTestId('fire'))
    })
    await waitFor(() => {
      expect(screen.getByText('hi there')).toBeInTheDocument()
    })
    expect(renderCount).toBe(1)
  })

  it('keeps notify as the generic severity escape hatch', async () => {
    mount()
    await fire(toast => toast.notify('saved', 'success'))
    expect(screen.getByRole('status')).toHaveTextContent('saved')
    expect(useNotify).toBeTypeOf('function')
  })

  it('renders each level with its own class, role and leading icon', async () => {
    mount()
    const cases: Array<{
      level: 'error' | 'warning' | 'info' | 'success'
      message: string
      notify: (toast: ToastApi) => void
      icon: string
      role: 'alert' | 'status'
    }> = [
      { level: 'error', message: 'failed', notify: toast => toast.reject('failed'), icon: errorIcon, role: 'alert' },
      { level: 'warning', message: 'caution', notify: toast => toast.warn('caution'), icon: warningIcon, role: 'status' },
      { level: 'info', message: 'notice', notify: toast => toast.info('notice'), icon: infoIcon, role: 'status' },
      { level: 'success', message: 'done', notify: toast => toast.succeed('done'), icon: successIcon, role: 'status' },
    ]
    for (const entry of cases) {
      await fire(entry.notify)
      const card = document.querySelector(`.toast--${entry.level}`) as HTMLElement | null
      expect(card).not.toBeNull()
      expect(card!.classList.contains('glass-panel')).toBe(true)
      expect(card!.classList.contains('toast')).toBe(true)
      expect(card!.getAttribute('role')).toBe(entry.role)
      const icon = card!.querySelector('.toast-icon')
      expect(iconMaskSrc(icon)).toBe(entry.icon)
      expect(icon!.classList.contains(`toast-icon--${entry.level}`)).toBe(true)
      fireEvent.click(within(card!).getByRole('button', { name: 'Close' }))
      expect(screen.queryByText(entry.message)).not.toBeInTheDocument()
    }
  })

  it('uses the neutral close button with the dialog-cancel icon', async () => {
    mount()
    await fire(toast => toast.reject('refused'))

    const close = within(screen.getByRole('alert')).getByRole('button', { name: 'Close' })
    expect(close.classList.contains('toast-close')).toBe(true)
    expect(iconMaskSrc(close.querySelector('.icon'))).toBe(closeIcon)
  })

  it('draws no MUI class anywhere in the toast stack', async () => {
    mount()
    await fire(toast => { toast.reject('refused'); toast.info('noted') })

    const stack = screen.getByTestId('toast-stack')
    expect(stack.className).not.toContain('Mui')
    expect(stack.querySelector('[class*="Mui"]')).toBeNull()
  })
})

describe('ToastContext life', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('an error lives 7 s, a success 4 s', async () => {
    mount()
    await fire(toast => { toast.reject('refused'); toast.succeed('done') })

    await advance(3999)
    expect(screen.getByText('done')).toBeInTheDocument()
    expect(screen.getByText('refused')).toBeInTheDocument()

    await advance(1)
    expect(screen.queryByText('done')).not.toBeInTheDocument()
    expect(screen.getByText('refused')).toBeInTheDocument()

    await advance(2999)
    expect(screen.getByText('refused')).toBeInTheDocument()
    await advance(1)
    expect(screen.queryByText('refused')).not.toBeInTheDocument()
  })

  // A browser reports an entry as both event families, so a test that sent only
  // one of them could pass against a handler listening to the other.
  function enter(card: HTMLElement, pointerType: string, clientX: number, clientY: number) {
    fireEvent.pointerEnter(card, { pointerType, clientX, clientY })
    fireEvent.mouseEnter(card, { clientX, clientY })
  }

  function move(card: HTMLElement, pointerType: string, clientX: number, clientY: number) {
    fireEvent.pointerMove(card, { pointerType, clientX, clientY })
    fireEvent.mouseMove(card, { clientX, clientY })
  }

  function leave(card: HTMLElement, pointerType: string) {
    fireEvent.pointerLeave(card, { pointerType })
    fireEvent.mouseLeave(card)
  }

  it('closes on time when it opens under a resting pointer', async () => {
    mount()
    await fire(toast => toast.reject('refused'))

    // The browser reports the entry, and possibly a move at the same place, for
    // a card that appeared under a pointer nobody touched.
    enter(screen.getByRole('alert'), 'mouse', 400, 700)
    move(screen.getByRole('alert'), 'mouse', 400, 700)
    // The hand still on the mouse nudges it a pixel.
    move(screen.getByRole('alert'), 'mouse', 401, 700)
    await advance(6999)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    await advance(1)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('pauses while the mouse moves over it and resumes with the remaining life', async () => {
    mount()
    await fire(toast => toast.reject('refused'))

    await advance(3000)
    enter(screen.getByRole('alert'), 'mouse', 400, 700)
    move(screen.getByRole('alert'), 'mouse', 410, 700)
    await advance(60_000)
    expect(screen.getByRole('alert')).toBeInTheDocument()

    leave(screen.getByRole('alert'), 'mouse')
    await advance(3999)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    await advance(1)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('never pauses for a touch, which may send no leave', async () => {
    mount()
    await fire(toast => toast.reject('refused'))

    enter(screen.getByRole('alert'), 'touch', 400, 700)
    move(screen.getByRole('alert'), 'touch', 410, 700)
    await advance(7000)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('restarts the timer for an identical message instead of stacking it', async () => {
    mount()
    await fire(toast => toast.reject('refused'))

    await advance(6000)
    await fire(toast => toast.reject('refused'))
    expect(screen.getAllByRole('alert')).toHaveLength(1)

    // Without the restart the original window would close at t=7000; a
    // restarted one closes at t=13000.
    await advance(999)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    await advance(6000)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    await advance(1)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows at most three and drops the oldest', async () => {
    mount()
    await fire(toast => toast.reject('first'))
    await fire(toast => toast.reject('second'))
    await fire(toast => toast.reject('third'))
    await fire(toast => toast.reject('fourth'))

    expect(screen.getAllByRole('alert')).toHaveLength(3)
    expect(screen.queryByText('first')).not.toBeInTheDocument()
    expect(screen.getByText('second')).toBeInTheDocument()
    expect(screen.getByText('fourth')).toBeInTheDocument()
  })

  it('never drops a sticky toast for a transient one', async () => {
    mount()
    await fire(toast => toast.reject('load failed', { persist: true }))
    await fire(toast => toast.reject('second'))
    await fire(toast => toast.reject('third'))
    await fire(toast => toast.reject('fourth'))

    expect(screen.getByText('load failed')).toBeInTheDocument()
    expect(screen.getAllByRole('alert')).toHaveLength(3)
  })

  it('a sticky toast outlives every duration until dismissed', async () => {
    mount()
    await fire(toast => toast.reject('autosave failed', { persist: true }))

    await advance(600_000)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('autosave failed')

    fireEvent.click(within(alert).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('withdraws a message that later recovered', async () => {
    mount()
    await fire(toast => toast.warn('Solver error: boom'))
    await fire(toast => toast.warn('Solver error: other'))
    await fire(toast => toast.dismiss('Solver error: boom'))

    expect(screen.queryByText('Solver error: boom')).not.toBeInTheDocument()
    expect(screen.getByText('Solver error: other')).toBeInTheDocument()
  })

  it('closes on the close button', async () => {
    mount()
    await fire(toast => toast.reject('refused'))

    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
