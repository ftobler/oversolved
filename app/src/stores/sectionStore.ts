// The section view's viewer state: a momentary inspection tool, not part of
// the document.
//
// Nothing here is persisted, goes through a Mutation or records an undo entry.
// The section is the pair of glasses the user looks through, like the view
// options beside it, and a stale one after a reload would be a confusing
// surprise rather than a restore.
import { create } from 'zustand'
import {
  NO_TILT, type BuiltinSectionPlaneId, type SectionPlaneSource, type SectionTilt,
} from '@/viewport/sectionTypes'
import { clampSectionTilt } from '@/viewport/sectionTilt'
import { roundTo } from '@/utils/core/round'

export interface SectionState {
  enabled: boolean
  // The card, the arrow and the rings are out. The tick closes them and keeps
  // the cut; only ever false while a section is on.
  controlsOpen: boolean
  plane: SectionPlaneSource
  // Where the plane returns to when a picked face or plane is removed: a
  // section always has a plane.
  lastBuiltin: BuiltinSectionPlaneId
  // Distance along the SOURCE normal, world units. The tilt pivots about this
  // point, so the Offset box keeps meaning the same thing once the plane is
  // turned. Held at three decimals: the cut, the arrow and the box all read this
  // one number, so rounding it here is what keeps them equal.
  offset: number
  // Rotation of the plane about its source frame's own axes, radians. Pitch
  // turns about `u`, then yaw about the pitched `v`; there is no roll.
  tilt: SectionTilt
  // Keep the other half-space.
  flipped: boolean
  // Why an enabled section turned itself off. Set when the picked plane or face
  // stops resolving after a solve; shown in the section card and the dropdown
  // note so the row going unchecked is not silent.
  disabledReason: string | null
  // The assembly's section chip is armed: the next face or plane click names the
  // section plane. The part editor's chip is an ordinary pick field
  // (`activePickField`) and never sets this.
  picking: boolean
  // The assembly holds the section's arrow or a ring, from the press to the
  // pointer's release. The page's Escape stands down for it: that Escape
  // abandons the drag, not the mate edit behind it.
  handleHeld: boolean
  // Derived: the enabled source resolves right now. Kept in the store so every
  // body can subscribe to one boolean instead of the moving plane data.
  resolved: boolean
  // True while a thumbnail capture is in flight. Section-only furniture (the
  // plane outline and drag arrow) hides itself, or a saved preview would carry
  // a cut-away guide into the document tile.
  capturing: boolean

  setEnabled: (on: boolean) => void
  // Put the card and the gizmo away and keep the cut. Not a commit: nothing is
  // recorded, and openControls brings them back on the same plane.
  closeControls: () => void
  openControls: () => void
  setPlane: (plane: SectionPlaneSource) => void
  // Drop a picked face or plane and return to the last builtin plane.
  clearPicked: () => void
  setOffset: (value: number) => void
  // The tilt is clamped to the cone where the plane still cuts along its own
  // normal (see clampSectionTilt), so no caller can park the section at 90.
  setTilt: (tilt: SectionTilt) => void
  resetTilt: () => void
  setFlipped: (flipped: boolean) => void
  toggleFlipped: () => void
  setPicking: (picking: boolean) => void
  // Abandon an armed pick without changing the current section plane.
  cancelPicking: () => void
  setHandleHeld: (held: boolean) => void
  setResolved: (resolved: boolean) => void
  setCapturing: (capturing: boolean) => void
  // Turn off because the source no longer resolves, with a reason to show.
  disable: (reason: string) => void
  reset: () => void
}

export const DEFAULT_SECTION_STATE = {
  enabled: false,
  controlsOpen: true,
  plane: { kind: 'builtin', id: 'front' } as SectionPlaneSource,
  lastBuiltin: 'front' as BuiltinSectionPlaneId,
  offset: 0,
  tilt: NO_TILT,
  flipped: false,
  disabledReason: null,
  picking: false,
  handleHeld: false,
  resolved: false,
  capturing: false,
} satisfies Pick<SectionState, 'enabled' | 'controlsOpen' | 'plane' | 'lastBuiltin' | 'offset' | 'tilt' | 'flipped' | 'disabledReason' | 'picking' | 'handleHeld' | 'resolved' | 'capturing'>

export const SECTION_SOURCE_GONE_REASON = 'Section off: the picked plane or face no longer resolves after the solve.'
// Phrased for the shared "Pick refused: ..." toast.
export const SECTION_FACE_NOT_FLAT_REASON = 'pick a flat face or a plane'

const OFFSET_QUANTUM = 1e3

/**
 * Whether a live section shows its controls. The viewports mount the arrow and
 * rings by this and the card opens by it, so the two leave and return together.
 */
export function sectionControlsShown(
  state: Pick<SectionState, 'enabled' | 'controlsOpen'>,
): boolean {
  return state.enabled && state.controlsOpen
}

/**
 * Whether the section card has anything to show. The card itself and the
 * assembly's right-column predicate both read this, so the column cannot stay
 * mounted for a card that draws nothing (or drop one that does). A thumbnail
 * capture reads the canvas only, so the card stays through a save: dropping it
 * would disarm its chip.
 */
export function sectionCardVisible(
  state: Pick<SectionState, 'enabled' | 'controlsOpen' | 'disabledReason'>,
): boolean {
  return sectionControlsShown(state) || state.disabledReason !== null
}

export const useSectionStore = create<SectionState>((set, get) => ({
  ...DEFAULT_SECTION_STATE,

  setEnabled: (on) => set({
    enabled: on, controlsOpen: true, disabledReason: null, picking: false, resolved: false,
  }),

  closeControls: () => {
    if (!get().enabled) return
    set({ controlsOpen: false, picking: false, handleHeld: false })
  },

  openControls: () => set({ controlsOpen: true }),

  // A new source starts untilted: the old angles were counted from the old
  // frame's axes and would point the new plane somewhere arbitrary.
  setPlane: (plane) => set({
    plane,
    ...(plane.kind === 'builtin' && { lastBuiltin: plane.id }),
    tilt: { ...NO_TILT },
    disabledReason: null,
  }),

  clearPicked: () => get().setPlane({ kind: 'builtin', id: get().lastBuiltin }),

  setOffset: (value) => {
    // A non-finite offset would place the plane at NaN and silently clip the
    // whole scene away; hold the previous value instead.
    if (!Number.isFinite(value)) return
    set({ offset: roundTo(value, OFFSET_QUANTUM) })
  },

  setTilt: (tilt) => {
    // A non-finite angle would turn the plane's normal into NaN and clip the
    // whole scene away; hold the previous pose instead, as setOffset does.
    if (!Number.isFinite(tilt.pitch) || !Number.isFinite(tilt.yaw)) return
    set({ tilt: clampSectionTilt(tilt) })
  },

  resetTilt: () => set({ tilt: { ...NO_TILT } }),

  setFlipped: (flipped) => set({ flipped }),

  toggleFlipped: () => set(s => ({ flipped: !s.flipped })),

  setPicking: (picking) => set({ picking }),

  cancelPicking: () => {
    if (get().picking) set({ picking: false })
  },

  setHandleHeld: (handleHeld) => {
    if (get().handleHeld !== handleHeld) set({ handleHeld })
  },

  setResolved: (resolved) => {
    if (get().resolved === resolved) return
    set({ resolved })
  },

  setCapturing: (capturing) => {
    if (get().capturing === capturing) return
    set({ capturing })
  },

  disable: (reason) => {
    if (!get().enabled && get().disabledReason === reason) return
    set({ enabled: false, controlsOpen: true, disabledReason: reason, picking: false, resolved: false })
  },

  reset: () => set({ ...DEFAULT_SECTION_STATE, tilt: { ...NO_TILT } }),
}))
