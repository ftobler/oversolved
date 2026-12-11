// When the part viewport's load-time zoom-to-fit may attempt.
//
// The fit is a document-load intent, armed by the first-solve callback. That
// callback is one macrotask behind the solve, and the solved part reaches the
// viewport through the store publication of the same solve, which can be a
// later render. `fitToContent` falls back to the reference planes when the part
// record is empty, and that fallback succeeds, so an attempt made in between
// spends the one fit on the planes and never refits when the part arrives.
export interface FitGateFacts {
  // The explicit Reset Viewport press: a deliberate user request on whatever is
  // on screen, so it answers to no load state.
  force: boolean
  // A sketch edit owns the camera; part changes during it must not reframe.
  editingSketch: boolean
  // The applied-solve marker as the viewport has seen it: zero until the render
  // that carries this document's first applied solve.
  solveApplied: number
}

export type FitGateDecision = 'attempt' | 'hold'

export function fitGate({ force, editingSketch, solveApplied }: FitGateFacts): FitGateDecision {
  if (force) return 'attempt'
  if (editingSketch) return 'hold'
  if (solveApplied < 1) return 'hold'
  return 'attempt'
}
