// The one transient-message surface: a short stack of toasts, bottom centre.
//
// Everything a user action can be refused with lands here, through the named
// functions rather than a raw severity string: `reject` for a refusal, `warn`
// for a caution, `info` for a notice and `succeed` for a completed action.
// `notify` stays as the thin generic for callers that pick the severity at run
// time; new code names the function. Fatal failures and failures with a place
// in the document do not use this surface (code_guideline.md, "where does a
// failure go").
//
// Design decisions, once:
// - bottom centre, one anchor for every severity (the top banner is gone);
// - an error lives 7 s, a warning 7 s, success and info 4 s, and moving the
//   mouse over a toast pauses its timer so a message being read cannot vanish;
//   a toast that opens under a resting pointer, or is touched, still times out;
// - at most three are visible, newest at the bottom, so two rapid refusals are
//   both readable instead of the second replacing the first;
// - an identical message already showing restarts its timer instead of
//   stacking a second copy;
// - `persist: true` is sticky (a failed autosave or a refused save must outlive
//   the toast life) and dismisses only by the close button;
// - every toast is a live region of its own: `role="alert"` for errors,
//   `role="status"` for the rest.

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
  type PointerEvent, type ReactNode,
} from 'react'
import { isPureClick } from '@/utils/pointerAbstraction'
import { Icon } from '@/components/shared/Icon'
import '@/components/layout/Glass.css'
import '@/contexts/ToastContext.css'
import closeIcon from '@/assets/icons/dialog-cancel.svg'
import errorIcon from '@/assets/icons/status-error.svg'
import warningIcon from '@/assets/icons/status-warning.svg'
import infoIcon from '@/assets/icons/status-info.svg'
import successIcon from '@/assets/icons/status-success.svg'

export type ToastSeverity = 'success' | 'error' | 'info' | 'warning'

export interface ToastOptions {
  // A second line under the message: the detail a sentence would otherwise
  // have to cram in. Always one line, never a title.
  detail?: string
  // Sticky until dismissed: a failure that must not vanish after the toast
  // life (a failed autosave, a refused save).
  persist?: boolean
}

export interface ToastApi {
  notify: (message: string, severity?: ToastSeverity, options?: ToastOptions) => void
  reject: (message: string, options?: ToastOptions) => void
  warn: (message: string, options?: ToastOptions) => void
  info: (message: string, options?: ToastOptions) => void
  succeed: (message: string, options?: ToastOptions) => void
  // Withdraw a message by its exact text: a failure that later recovered must
  // not keep claiming it did not (a solve error after the retry succeeded).
  dismiss: (message: string) => void
}

interface ToastItem {
  id: number
  message: string
  detail?: string
  severity: ToastSeverity
  // Milliseconds until auto-hide; Infinity is a sticky toast.
  duration: number
}

// An error needs longer than a confirmation, and a warning reads like an error.
const DURATION_MS: Record<ToastSeverity, number> = {
  error: 7000,
  warning: 7000,
  success: 4000,
  info: 4000,
}

// Three fit above the tallest editor chrome; a fourth would start covering the
// toolbar, and two pending refusals are the common burst.
const MAX_VISIBLE = 3

const LEVEL_ICONS: Record<ToastSeverity, string> = {
  error: errorIcon,
  warning: warningIcon,
  info: infoIcon,
  success: successIcon,
}

const ToastContext = createContext<ToastApi | null>(null)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const nextId = useRef(0)

  const dismiss = useCallback((id: number) => {
    setToasts(prev => prev.filter(toast => toast.id !== id))
  }, [])

  const dismissMessage = useCallback((message: string) => {
    setToasts(prev => prev.filter(toast => toast.message !== message))
  }, [])

  const push = useCallback((message: string, severity: ToastSeverity, options?: ToastOptions) => {
    setToasts(prev => {
      const item: ToastItem = {
        id: ++nextId.current,
        message,
        detail: options?.detail,
        severity,
        duration: options?.persist ? Infinity : DURATION_MS[severity],
      }
      // A repeat restarts the shown toast instead of stacking a duplicate; the
      // new id remounts the card, which is what re-arms its timer.
      const duplicate = prev.findIndex(candidate =>
        candidate.message === item.message
        && candidate.detail === item.detail
        && candidate.severity === item.severity)
      if (duplicate >= 0) {
        const next = [...prev]
        next[duplicate] = item
        return next
      }
      const next = [...prev, item]
      // Drop the oldest non-sticky first: a load or autosave failure must not
      // be pushed out by a burst of action refusals.
      while (next.length > MAX_VISIBLE) {
        const transient = next.findIndex(candidate => candidate.duration !== Infinity)
        next.splice(transient >= 0 ? transient : 0, 1)
      }
      return next
    })
  }, [])

  // notify is already useCallback-stable; memoizing the value object too keeps its
  // identity stable across renders (e.g. a toast opening or closing) that don't
  // touch the API.
  const value = useMemo<ToastApi>(() => ({
    notify: (message, severity = 'info', options) => push(message, severity, options),
    reject: (message, options) => push(message, 'error', options),
    warn: (message, options) => push(message, 'warning', options),
    info: (message, options) => push(message, 'info', options),
    succeed: (message, options) => push(message, 'success', options),
    dismiss: dismissMessage,
  }), [push, dismissMessage])

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div data-testid="toast-stack" className="toast-stack">
        {toasts.map(toast => (
          <ToastCard key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  )
}

function ToastCard({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: number) => void }) {
  const [paused, setPaused] = useState(false)
  // What is left of the life after earlier hover windows. Kept in a ref so a
  // pause/resume pair does not restart the full duration.
  const remaining = useRef(toast.duration)
  // Where the mouse was when it and the card first met. Browsers report an
  // entry, and may report a move, for a card that appeared under a pointer
  // nobody touched; only a real move away from this point, not the jitter of
  // a resting hand, is a deliberate hover.
  const metAt = useRef<readonly [number, number] | null>(null)

  const onPointerMeet = (event: PointerEvent) => {
    // A touch may never send the leave that would resume the timer.
    if (event.pointerType !== 'mouse') return
    const at = [event.clientX, event.clientY] as const
    if (metAt.current === null) {
      metAt.current = at
    } else if (!isPureClick(metAt.current, at)) {
      setPaused(true)
    }
  }

  const onPointerLeave = () => {
    metAt.current = null
    setPaused(false)
  }

  useEffect(() => {
    if (toast.duration === Infinity || paused) return
    const startedAt = Date.now()
    const timer = setTimeout(() => onDismiss(toast.id), remaining.current)
    return () => {
      clearTimeout(timer)
      remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt))
    }
  }, [paused, toast.duration, toast.id, onDismiss])

  const isError = toast.severity === 'error'
  return (
    <div
      className={`glass-panel toast toast--${toast.severity}`}
      role={isError ? 'alert' : 'status'}
      onPointerEnter={onPointerMeet}
      onPointerMove={onPointerMeet}
      onPointerLeave={onPointerLeave}
    >
      <Icon className={`toast-icon toast-icon--${toast.severity}`} src={LEVEL_ICONS[toast.severity]} />
      <div className="toast-content">
        <span className="toast-message">{toast.message}</span>
        {toast.detail !== undefined && (
          <span className="toast-detail">{toast.detail}</span>
        )}
      </div>
      <button
        type="button"
        className="toast-close"
        onClick={() => onDismiss(toast.id)}
        aria-label="Close"
        title="Close"
      >
        <Icon src={closeIcon} />
      </button>
    </div>
  )
}

// eslint-disable-next-line react-refresh/only-export-components -- module also exports the toast hooks alongside the ToastProvider component
export function useToast(): ToastApi {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast must be used inside ToastProvider')
  return ctx
}

// eslint-disable-next-line react-refresh/only-export-components -- module also exports the notify hooks alongside the ToastProvider component
export function useNotify(): ToastApi['notify'] {
  return useToast().notify
}

// Lenient variants for sites that can render in test harnesses without a
// provider: no provider means no toast, and that must not crash the render.
// Production always sits under ToastProvider. The no-op fallback is
// module-stable so a provider-less caller's callback identity never churns a
// useMemo/effect dependency.
const noopToast: ToastApi = {
  notify: () => undefined,
  reject: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  succeed: () => undefined,
  dismiss: () => undefined,
}

// eslint-disable-next-line react-refresh/only-export-components -- the safe toast hook is a sibling of useToast, same rule exemption
export function useToastSafe(): ToastApi {
  return useContext(ToastContext) ?? noopToast
}

// eslint-disable-next-line react-refresh/only-export-components -- the safe notify hook is a sibling of useToast, same rule exemption
export function useNotifySafe(): ToastApi['notify'] {
  return useToastSafe().notify
}
