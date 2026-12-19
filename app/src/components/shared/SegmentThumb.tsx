import { useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'
import './SegmentThumb.css'

/** The one lit thumb shared by every Lit segmented track. */
export function SegmentThumb() {
  return <span className="segment-thumb" aria-hidden="true" />
}

/**
 * Places a segmented track's thumb under its chosen segment. The thumb is one
 * positioned child of the track; the hook measures that segment and writes its
 * box onto the track's custom properties, so a resize costs no React render.
 * `activeIndex` -1 hides the thumb until a segment is chosen. `resetKey` names
 * the logical control: when it changes on a reused track (switching features),
 * the next placement snaps without a transition.
 */
// eslint-disable-next-line react-refresh/only-export-components -- the thumb element and the hook that measures for it are one shared unit
export function useSegmentThumb(
  trackRef: RefObject<HTMLElement | null>,
  activeIndex: number,
  segmentSelector?: string,
  resetKey?: string,
): void {
  const resetKeyRef = useRef(resetKey)
  useLayoutEffect(() => {
    const track = trackRef.current
    if (!track) return
    let readyFrame = 0

    if (resetKeyRef.current !== resetKey) {
      resetKeyRef.current = resetKey
      delete track.dataset.thumbReady
    }

    const segments = (): HTMLElement[] => {
      if (segmentSelector !== undefined) {
        return Array.from(track.querySelectorAll<HTMLElement>(segmentSelector))
      }
      // The thumb is the track's first child and is not a segment.
      return Array.from(track.children).filter(
        (child): child is HTMLElement =>
          child instanceof HTMLElement && !child.classList.contains('segment-thumb'),
      )
    }

    const measure = (): boolean => {
      const segment = activeIndex >= 0 ? segments()[activeIndex] : undefined
      track.dataset.thumbVisible = segment ? 'true' : 'false'
      if (!segment) {
        track.dataset.thumbDisabled = 'false'
        // With no box measured, the first real placement must not slide in
        // from the corner either.
        delete track.dataset.thumbReady
        return false
      }
      track.style.setProperty('--thumb-x', `${segment.offsetLeft}px`)
      track.style.setProperty('--thumb-y', `${segment.offsetTop}px`)
      track.style.setProperty('--thumb-w', `${segment.offsetWidth}px`)
      track.style.setProperty('--thumb-h', `${segment.offsetHeight}px`)
      const disabled = segment.matches(':disabled') || segment.querySelector(':disabled') !== null
      track.dataset.thumbDisabled = disabled ? 'true' : 'false'
      return true
    }

    const placed = measure()
    // The first placement is already done; the transition arrives one frame
    // later so mounting a dialog, switching features or choosing the first
    // segment after a hidden state never sweeps the thumb in from its corner.
    if (placed && track.dataset.thumbReady !== 'true') {
      readyFrame = requestAnimationFrame(() => {
        track.dataset.thumbReady = 'true'
      })
    }

    let resizeObserver: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => { measure() })
      resizeObserver.observe(track)
    }
    // Disabled is a DOM property on the segments (a button or a radio inside
    // its label), so observe it rather than waiting for an index change.
    let disabledObserver: MutationObserver | null = null
    if (typeof MutationObserver !== 'undefined') {
      disabledObserver = new MutationObserver(() => { measure() })
      disabledObserver.observe(track, {
        subtree: true,
        attributes: true,
        attributeFilter: ['disabled'],
      })
    }
    return () => {
      if (readyFrame) cancelAnimationFrame(readyFrame)
      resizeObserver?.disconnect()
      disabledObserver?.disconnect()
    }
  }, [trackRef, activeIndex, segmentSelector, resetKey])
}
