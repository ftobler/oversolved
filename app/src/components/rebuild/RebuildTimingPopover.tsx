import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { RebuildValidation } from '@/types/cad'
import { formatMs } from '@/components/rebuild/formatMs'
import type { TimingRow } from '@/components/rebuild/timingRows'
import { placeAnchoredPopover, type PopoverPlacement } from '@/components/dialogs/menuPosition'
import '@/components/rebuild/RebuildTimingPopover.css'

interface RebuildTimingPopoverProps {
  timings: readonly TimingRow[]
  isVisible: boolean
  // The rebuild button's hover hint, drawn under the header. The button carries
  // no title, so this is the one hint surface and nothing overlaps the rows.
  hint?: string
  onMouseEnter?: () => void
  onMouseLeave?: () => void
  validation?: RebuildValidation | null
  // The control the popover hangs from. The part and assembly trees both put it
  // in a card that clips its children, so the popover is portaled to the body
  // and placed against this element instead of its DOM parent. A standalone
  // render (a test of the rows) passes none and stays unplaced.
  anchorRef?: RefObject<HTMLElement | null>
}

function validationBadge(v: RebuildValidation) {
  if (v.passed) {
    return { color: '#2e7d32', symbol: '✓', label: 'rebuild matches', kind: 'green' as const }
  }
  if (v.fp_only) {
    return { color: '#f9a825', symbol: '⚠', label: `L${v.level} FP drift only`, kind: 'yellow' as const }
  }
  return { color: '#c62828', symbol: '✕', label: `L${v.level} structural mismatch`, kind: 'red' as const }
}

export function RebuildTimingPopover({ timings, hint, isVisible, onMouseEnter, onMouseLeave, validation, anchorRef }: RebuildTimingPopoverProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null)

  // Measure and place before paint, so the raw corner is never seen. It runs
  // again when a new row list or verdict arrives (the badge can widen the
  // header), and the listeners below cover a window resize or a scroll that
  // moves the anchor out from under the popover. jsdom reports zero rects,
  // which the helper still clamps.
  const place = useCallback(() => {
    const element = rootRef.current
    const anchor = anchorRef?.current
    if (!element || !anchor) return
    const rect = element.getBoundingClientRect()
    const next = placeAnchoredPopover(
      anchor.getBoundingClientRect(),
      { width: rect.width, height: rect.height },
      { width: window.innerWidth, height: window.innerHeight },
    )
    setPlacement(previous => (
      previous && previous.left === next.left && previous.top === next.top && previous.maxHeight === next.maxHeight
        ? previous
        : next
    ))
  }, [anchorRef])

  useLayoutEffect(() => {
    if (!isVisible) return
    place()
  }, [isVisible, timings, validation, place])

  useEffect(() => {
    if (!isVisible) return
    const onResize = () => place()
    const onScroll = (event: Event) => {
      // Scrolling the popover's own rows moves their content, not the anchor.
      if (rootRef.current?.contains(event.target as Node)) return
      place()
    }
    window.addEventListener('resize', onResize)
    // Capture: a list inside a card scrolls too, and that moves the anchor.
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [isVisible, place])

  if (!isVisible) return null

  const totalMs = timings.reduce((sum, row) => sum + row.ms, 0)

  const badge = validation ? validationBadge(validation) : null

  // The helper's own cap is what keeps the popover inside a short window; 60vh
  // is what keeps a tall one from showing a wall of rows.
  const style: CSSProperties | undefined = placement
    ? { left: placement.left, top: placement.top, maxHeight: `min(60vh, ${placement.maxHeight}px)` }
    : undefined

  return createPortal(
    <div ref={rootRef} className="rebuild-timing-popover" style={style} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave}>{/* dialog */}
      <div className="popover-header">
        <strong>Rebuild Times</strong>
        {badge && (
          <span
            className={`rebuild-validation-badge rebuild-validation-${badge.kind}`}
            data-testid="rebuild-validation-badge"
            data-validation-kind={badge.kind}
            title={badge.label}
            style={{ color: badge.color, marginLeft: 8, fontWeight: 'bold' }}
          >
            {badge.symbol} {badge.label}
          </span>
        )}
        {/* The hover hint. It draws here, beside the timing rows, so the button
            needs no title and the two can never overlap. */}
        {hint && <span className="popover-hint">{hint}</span>}
      </div>
      {timings.length > 0 && (
        <>
          <div className="popover-rows">
            {timings.map(e => (
              <div key={e.id} className="stat-row">
                <span className="label">{e.label}:</span>
                <span className="value">{formatMs(e.ms)}</span>
              </div>
            ))}
          </div>
          <div className="popover-total">
            <div className="stat-row total">
              <span className="label">Total:</span>
              <span className="value">{formatMs(totalMs)}</span>
            </div>
          </div>
        </>
      )}
    </div>,
    document.body,
  )
}
