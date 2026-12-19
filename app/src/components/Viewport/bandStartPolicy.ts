// Whether a left press on the pane may open a rubber-band box sweep.
//
// Three independent reasons to decline, all of them "this press already
// belongs to something else":
//  - the press hit a pick target, and the id-buffer dispatcher owns it;
//  - a dimension placement is pending, and the next empty-space click IS the
//    placement. Letting a box open there costs the dimension twice: the band's
//    teardown claims the trailing click (bandClickGuard) so
//    finalizeDimensionPlacement never runs, and the committed box replaces the
//    user's normal selection on top of that;
//  - drawing tools commit on pointer-down, so the gesture is a draw.
//
// `pressHit` is the dispatcher's synchronous resolve of this very press
// (idDispatch/pressHit): a layer for a hit, null for a resolved miss, undefined
// when the press was not resolved. A resolved press is the authority and the
// hover is ignored either way: hover lags the pointer, so an empty hover must
// not let a band open over a label the press hit (the label drag owns it), and
// a stale hover must not block a real empty-space press. Only an unresolved
// press falls back to the hover as its geometry guard.
export function shouldOpenRubberBand(s: {
  activeTool: string | null
  dimensionPickCount: number
  hasHover: boolean
  pressHit: string | null | undefined
}): boolean {
  if (s.pressHit !== undefined && s.pressHit !== null) return false
  if (s.pressHit === undefined && s.hasHover) return false
  if (s.activeTool === 'dimension') return s.dimensionPickCount === 0
  return s.activeTool === null || s.activeTool === 'drag'
}
