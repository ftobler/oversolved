import { useCallback, useRef } from 'react'
import type { MutableRefObject } from 'react'
import type { Line2 } from 'three-stdlib'

// Breathing room either side of the digits, in CSS pixels, so a cut line does
// not touch the glyph block's own padding.
export const LABEL_GAP_PADDING_PX = 4

// The pieces a dimension uses to break its own geometry around its value label,
// shared by the linear line and the angle arc. The cut is computed in useFrame
// and written straight into the mounted Line2, so a camera move never
// re-renders the overlay.
//
// A drei Line is a Line2, and its endpoints live in its LineGeometry's
// `instanceStart`/`instanceEnd` interleaved attributes; `position` is only the
// eight-vertex endcap template. `setPositions` is the supported write: it
// rebuilds both instance attributes and recomputes the bounds frustum culling
// reads, so writing it only when the cut changes keeps its allocation off the
// per-frame path. (The arrow tails and extension lines in primitives.tsx still
// write `attributes.position`; that is the endcap template, not the endpoints,
// so their zoom-time resize is inert -- tracked in backlog.)

/** Replace a Line2 polyline in place and show it. `flat` is the same
 *  x, y, z triple stream the `points` prop is built from. */
export function showLinePoints(line: Line2 | null, flat: number[]): void {
  if (!line) return
  line.geometry.setPositions(flat)
  line.visible = true
}

/** The two-point span linear's halves and leader use. */
export function showLineSpan(line: Line2 | null, x1: number, y1: number, x2: number, y2: number): void {
  showLinePoints(line, [x1, y1, 0, x2, y2, 0])
}

/** An absent span is not "a collapsed point": the shader normalizes the segment
 *  direction, and a zero vector turns the endcap maths into NaN. Hide the
 *  object and leave the last real endpoints in its geometry instead. */
export function hideLine(line: Line2 | null): void {
  if (line) line.visible = false
}

/**
 * The rendered text block as the browser lays it out, which is the only
 * truthful footprint of a value whose width depends on the formatted string.
 * `onTextElement` goes to `DimensionLabel`, which calls it when the glyph
 * element attaches; attaching asks for a frame because the viewport's
 * on-demand loop may have no further one to measure it in.
 *
 * `measure` re-reads the box while the label string is new or the width is
 * still zero (a fresh element has not been laid out), and returns null until
 * there is a width to work with. `onAttach` lets a caller reset its own
 * per-element state (the linear label's written rotation) on a replacement.
 */
export function useMeasuredLabelText(
  label: string,
  invalidate: (() => void) | undefined,
  onAttach?: () => void,
): {
  textElRef: MutableRefObject<HTMLDivElement | null>
  onTextElement: (element: HTMLDivElement | null) => void
  measure: () => { width: number; height: number } | null
} {
  const textElRef = useRef<HTMLDivElement | null>(null)
  const measured = useRef({ label: '', width: 0, height: 0 })

  const onTextElement = useCallback((element: HTMLDivElement | null) => {
    textElRef.current = element
    onAttach?.()
    if (element && typeof invalidate === 'function') invalidate()
  }, [invalidate, onAttach])

  const measure = () => {
    const text = textElRef.current
    if (!text) return null
    if (measured.current.label !== label || measured.current.width <= 0) {
      measured.current = { label, width: text.offsetWidth, height: text.offsetHeight }
    }
    return measured.current.width > 0
      ? { width: measured.current.width, height: measured.current.height }
      : null
  }

  return { textElRef, onTextElement, measure }
}
