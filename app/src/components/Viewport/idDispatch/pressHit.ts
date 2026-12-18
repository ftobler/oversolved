/**
 * The synchronous pick of the latest primary left press, handed from the
 * id-buffer dispatcher to the pane's band gate.
 *
 * Two listeners see the same pointerdown: the dispatcher's native listener on
 * the canvas resolves it (label DOM boxes first, then the ID buffer) and arms
 * whatever drag the hit owns; the pane's React handler then decides whether a
 * box sweep may start. The pane used to answer from the asynchronous hover
 * state, which lags the pointer, so a press on a dimension label right after a
 * drop (hover cleared while the label was dragged) armed both the label drag
 * and the band. The dispatcher's own hit is the press's single owner.
 *
 * The record is keyed on the native event object, and only the last one is
 * kept: React's `e.nativeEvent` is the same PointerEvent the canvas listener
 * saw, so the reader can never pick up a different press. The canvas listener
 * is native on a descendant of the pane, so it runs before React's
 * root-delegated handler for the same event; should that order ever break, the
 * reader finds no record and falls back to hover, never worse than before.
 */
let lastEvent: Event | null = null
let lastLayer: string | null = null

/** Record the press's resolved hit: its layer, or null for a resolved miss. */
export function notePressHit(event: Event, layer: string | null): void {
  lastEvent = event
  lastLayer = layer
}

/**
 * The hit layer recorded for exactly this event, null for a resolved miss, or
 * undefined when the dispatcher did not resolve this press (no canvas, no
 * pipeline, a mid-rebuild buffer, or an event it never saw).
 */
export function pressHitFor(event: Event): string | null | undefined {
  return event === lastEvent ? lastLayer : undefined
}
