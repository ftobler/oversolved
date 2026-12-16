import { useCallback, useEffect, useRef } from 'react'
import { stepPlainNumber } from './wheelStep'

interface WheelStepOptions {
  // What the box currently shows. Read live so the handler never churns.
  readText: () => string
  // The field's own validation; undefined means every step commits.
  accept?: (next: number) => boolean
  // Commit, through the caller's normal path (NOT a direct store write).
  onStep: (next: number) => void
  // Attaches the listener only when the field is enabled.
  enabled?: boolean
  // Optional caller-owned ref (e.g. an uncontrolled input) to attach to.
  inputRef?: React.RefObject<HTMLInputElement | null>
}

// Attaches a non-passive `wheel` listener that steps a numeric box by exactly
// one per notch. Returns a ref to spread onto the `<input>`.
//
// React registers its synthetic `onWheel` as passive at the root, so a native
// listener is required to call `preventDefault()`. Everything the handler needs
// is read through `latest` (updated every render via an effect, not during
// render), so the listener never re-subscribes per keystroke.
//
// The listener follows the element itself: a component can render null while
// its dialog is closed and mount the input later, so the binding effect runs
// after every render and re-binds only when the current element or enabled
// state differs from the one it is attached to.
export function useWheelStep(opts: WheelStepOptions): React.RefObject<HTMLInputElement | null> {
  const internalRef = useRef<HTMLInputElement | null>(null)
  const ref = opts.inputRef ?? internalRef
  const latest = useRef(opts)
  // Keep the handler's view of the options fresh without writing during render.
  useEffect(() => { latest.current = opts })

  const onWheel = useCallback((e: WheelEvent) => {
    if (e.deltaY === 0) return  // pure horizontal scroll: not a step
    const dir: 1 | -1 = e.deltaY < 0 ? 1 : -1  // sign only, magnitude ignored
    const next = stepPlainNumber(latest.current.readText(), dir)
    if (next === null) return  // not a number: fall through to the panel scroll
    e.preventDefault()  // the field owns this gesture
    if (latest.current.accept && !latest.current.accept(next)) return  // hold at the boundary
    latest.current.onStep(next)
  }, [])

  const attached = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    const next = opts.enabled === false ? null : ref.current
    if (attached.current === next) return
    if (attached.current) attached.current.removeEventListener('wheel', onWheel)
    attached.current = next
    if (next) next.addEventListener('wheel', onWheel, { passive: false })
  })

  useEffect(() => () => {
    if (attached.current) {
      attached.current.removeEventListener('wheel', onWheel)
      attached.current = null
    }
  }, [onWheel])

  return ref
}
