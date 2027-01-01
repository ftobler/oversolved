// When a viewport's load-time zoom-to-fit may attempt.
//
// The fit is a document-load intent, armed by the first-solve callback or the
// document mount. That callback is one macrotask behind the solve, and the
// solved geometry reaches the viewport through the store publication of the
// same solve, which can be a later render. `fitToContent` falls back to the
// reference planes when the part record is empty, and that fallback succeeds,
// so an attempt made in between spends the one fit on the planes and never
// refits when the part arrives. A part record that has entries but no usable
// vertex bounds yet must hold for the same reason: its scene fallback would
// frame the planes instead of the arriving bodies.
export interface FitGateFacts {
  // The cube's Home press: a deliberate user request on whatever is on screen,
  // so it answers to no load state.
  force: boolean
  // A sketch edit owns the camera; part changes during it must not reframe.
  editingSketch: boolean
  // The applied-solve marker as the viewport has seen it: zero until the render
  // that carries this document's first applied solve.
  solveApplied: number
  // Whether the published part record has any entries at all. Omitted keeps the
  // historical "empty record" behavior for callers that pass no part set.
  hasParts?: boolean
  // Whether at least one published part has finite vertex bounds to measure.
  // A record with entries but no bounds yet holds rather than spending the fit
  // on the reference-plane scene fallback.
  hasPartBounds?: boolean
  // Whether an unforced fit on an empty part record frames the reference planes
  // once (the part editor's solved empty document), or holds for arriving parts
  // (the assembly, whose Home is the explicit plane fit).
  emptyPartsFits?: boolean
  // A live part gesture owns the scene; the assembly holds its load fit while a
  // manipulation is open.
  manipulating?: boolean
}

export type FitGateDecision = 'attempt' | 'hold'

export function fitGate({
  force,
  editingSketch,
  solveApplied,
  hasParts = false,
  hasPartBounds = hasParts,
  emptyPartsFits = true,
  manipulating = false,
}: FitGateFacts): FitGateDecision {
  if (force) return 'attempt'
  if (editingSketch || manipulating) return 'hold'
  if (solveApplied < 1) return 'hold'
  if (hasParts) return hasPartBounds ? 'attempt' : 'hold'
  return emptyPartsFits ? 'attempt' : 'hold'
}
