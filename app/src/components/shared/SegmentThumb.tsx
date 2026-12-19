import { useLayoutEffect } from 'react'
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
 * `activeIndex` -1 hides the thumb until a segment is chosen.
 */
// eslint-disable-next-line react-refresh/only-export-components -- the thumb element and the hook that measures for it are one shared unit
export function useSegmentThumb(
  trackRef: RefObject<HTMLElement | null>,
  activeIndex: number,
  segmentSelector?: string,
): void {
  useLayoutEffect(() => {
    const track = trackRef.current
    if (!track) return
    let readyFrame = 0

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

    const measure = () => {
      const segment = activeIndex >= 0 ? segments()[activeIndex] : undefined
      track.dataset.thumbVisible = segment ? 'true' : 'false'
      if (!segment) {
        track.dataset.thumbDisabled = 'false'
        return
      }
      track.style.setProperty('--thumb-x', `${segment.offsetLeft}px`)
      track.style.setProperty('--thumb-y', `${segment.offsetTop}px`)
      track.style.setProperty('--thumb-w', `${segment.offsetWidth}px`)
      track.style.setProperty('--thumb-h', `${segment.offsetHeight}px`)
      const disabled = segment.matches(':disabled') || segment.querySelector(':disabled') !== null
      track.dataset.thumbDisabled = disabled ? 'true' : 'false'
    }

    measure()
    // The first placement is already done; the transition arrives one frame
    // later so mounting a dialog or switching features never sweeps the thumb
    // in from its default corner.
    if (track.dataset.thumbReady !== 'true') {
      readyFrame = requestAnimationFrame(() => {
        track.dataset.thumbReady = 'true'
      })
    }

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure)
      observer.observe(track)
    }
    return () => {
      if (readyFrame) cancelAnimationFrame(readyFrame)
      observer?.disconnect()
    }
  }, [trackRef, activeIndex, segmentSelector])
}
