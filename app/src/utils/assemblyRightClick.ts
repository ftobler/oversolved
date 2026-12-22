// PURE LOGIC -- no React, no store, no three.js.
//
// Which part menu a viewport right release opens. Kept out of the menu builders
// so the tree (which imports them) does not drag the picking layer, and three,
// into a presentational component; the viewport is the only caller.

import { decideAssemblyHit, type AssemblyHit } from '@/utils/assemblyHitDecision'
import { parseAssemblyEntityKey } from '@/utils/assemblyMeasurements'
import type { ClickGestureState } from '@/utils/clickGesture'
import type { AssemblyMenuSubject } from '@/utils/assemblyContextMenu'

/** The gesture and mode gates a viewport right-click answers to. */
export interface RightClickMenuState {
  // A pick chip is armed: that click aims a reference and must not open a menu.
  aiming: boolean
  // A triad gesture is live: its release belongs to the manipulation.
  dragging: boolean
  // The release closed a touch or pen hold, so the click tracker's button is 0
  // (a finger has no second button) and the hold stands in for the right one.
  longPress?: boolean
}

/**
 * The menu a viewport right release opens, or null for nothing.
 *
 * The decision is on the RELEASE, not on the `contextmenu` event: Chrome on
 * Linux fires `contextmenu` on the press that starts the camera orbit, so the
 * event cannot tell a menu click from an orbit. `click` is the gesture machine's
 * tracker after the release, which is how a right drag that swung the camera
 * opens nothing. A touch or pen hold is the same stationary release with the
 * finger's own button, so `longPress` opens it for that too.
 *
 * A hit on an instance opens its part menu. Empty space opens the viewport
 * board: the one document-wide visibility command, Show all parts. A gizmo
 * handle on top is chrome rather than empty space and opens nothing, as does an
 * assembly built-in (those keys do not parse as an instance entity).
 */
export function rightClickMenuSubject(
  click: ClickGestureState,
  hits: readonly AssemblyHit[],
  state: RightClickMenuState,
): AssemblyMenuSubject | null {
  // The right button only, or a hold standing in for it; the left is the
  // selector's and the middle pans.
  const secondary = click.button === 2 || state.longPress === true
  if (!secondary || click.wasDrag) return null
  if (state.aiming || state.dragging) return null
  const decision = decideAssemblyHit(hits)
  // A handle is chrome, not empty space: a press on it belongs to the triad or
  // the section, never to a menu.
  if (decision.gizmoHandle !== null || decision.sectionHandle !== null) return null
  if (decision.entityKey === null) return { kind: 'viewport' }
  const parsed = parseAssemblyEntityKey(decision.entityKey)
  if (parsed === null) return null
  // The entity key leads with the top-level instance handle: a sub-assembly leaf
  // is drawn and solved under the instance that moves and carries `fixed`, so
  // its hit opens that instance's menu, not the read-only child one.
  return { kind: 'part', handle: parsed.handle }
}
