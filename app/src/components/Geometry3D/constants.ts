import type { ColorRepresentation } from 'three'
import type { PartFinish } from '@/types/cad'
import {
  RENDER_ORDER_DEFAULT,
  RENDER_ORDER_EDITING,
  RENDER_ORDER_HIGHLIGHT,
  RENDER_ORDER_SKETCH_FILL,
  COLOR_PART_DEFAULT,
  COLOR_PART_SELECTED,
  COLOR_PART_EDGE,
  COLOR_PART_EDGE_SEL,
  COLOR_PART_REMOVED,
  DEFAULT_PART_ROUGHNESS,
  COLOR_ERROR,
  COLOR_SOLVED,
  COLOR_FULLY_CONSTRAINED,
  COLOR_INACTIVE,
  COLOR_HOVER,
  COLOR_SELECTED,
  COLOR_SELECTED_EDITING,
  COLOR_HINT,
  COLOR_HINT_FAILED,
  HINT_BLEND,
  blendToward,
  COLOR_CONSTRAINT_HOVER,
  COLOR_SELECTED_SKETCH,
  COLOR_ERROR_DEEP,
  COLOR_CONSTRAINT_AT_EXTREME,
  COLOR_PREVIEW,
  COLOR_PROJECTED,
  COLOR_SNAP,
  EDGE_HIGHLIGHT_LINE_WIDTH,
} from '@/utils/core/partColors'

export {
  COLOR_PART_DEFAULT,
  COLOR_PART_EDGE,
  COLOR_PART_SELECTED,
  COLOR_PART_EDGE_SEL,
  COLOR_PART_REMOVED,
  DEFAULT_PART_ROUGHNESS,
  COLOR_SOLVED,
  COLOR_FULLY_CONSTRAINED,
  COLOR_ERROR,
  COLOR_ERROR_DEEP,
  COLOR_CONSTRAINT_AT_EXTREME,
  COLOR_INACTIVE,
  COLOR_HOVER,
  COLOR_SELECTED,
  COLOR_SELECTED_EDITING,
  COLOR_MATE_REF_B,
  COLOR_SELECTED_SKETCH,
  selectionColor,
  HOVER_BLEND,
  blendWhite,
  blendToward,
  COLOR_HINT,
  COLOR_HINT_FAILED,
  HINT_BLEND,
  COLOR_CONSTRAINT_HOVER,
  COLOR_PREVIEW,
  COLOR_PREVIEW_EDGE,
  COLOR_PROJECTED,
  COLOR_SNAP,
  RENDER_ORDER_DEFAULT,
  RENDER_ORDER_EDITING,
  RENDER_ORDER_HIGHLIGHT,
  RENDER_ORDER_ANCHOR_HOVER,
  RENDER_ORDER_SKETCH_FILL,
  RENDER_ORDER_SECTION_CAP,
  RENDER_ORDER_GIZMO,
  RENDER_ORDER_GIZMO_EMPHASIS,
  RENDER_ORDER_ID_DEBUG,
  EDGE_HIGHLIGHT_LINE_WIDTH,
} from '@/utils/core/partColors'

// ─── anchor ball tones ───
// The assembly anchor ball is a small checkered sphere (user, 2026-12-15), not
// an RGB triad. Its eight octants alternate these two tones in the shader,
// which takes them as uniforms; no shader source hard-codes a hex. The latched
// orb under the cursor swaps its dark octants for the hover accent and draws
// unshaded, so its hover pop is its own token, never the selection colour.
export const COLOR_ANCHOR_DARK = '#2a2a2a'
export const COLOR_ANCHOR_LIGHT = '#d8d8d8'
export const COLOR_ANCHOR_HOVER_ACCENT = '#ff7a1a'

// ─── highlight precedence ───
// The one question every highlight painter asks: which of the live states claims
// this primitive? Selection outranks hover, because a click is the durable answer
// to "what am I acting on" and the hover under the cursor is only the next
// candidate. The relation hint is the weakest: it answers "this is related to
// what you selected", not "this is what you selected", so a hover or selection
// always wins. The failure tier of the hint (a pick the solve refused) sits just
// above the plain hint: it is still a hint, only a red one. Every painter (sketch
// lines, dots, helix, planes, sketch areas, B-rep outlines and the vertex/colour
// buffers) calls this, so a primitive that is both selected and hovered reads the
// same everywhere: one colour, one render layer.
export type HighlightState = 'selected' | 'hovered' | 'hinted-failed' | 'hinted' | null

export function highlightState(
  selected: boolean,
  hovered: boolean,
  hinted = false,
  hintedFailed = false,
): HighlightState {
  if (selected) return 'selected'
  if (hovered) return 'hovered'
  if (hintedFailed) return 'hinted-failed'
  if (hinted) return 'hinted'
  return null
}

// ─── highlight overlay recipe ───
// The material a hovered or selected B-rep primitive is outlined with. Hover
// and selection differ ONLY in colour: `depthTest: false` keeps the marker
// above the body it outlines, and `transparent: true` puts it in the sorted
// pass after every opaque layer, so the body fill (order 0) and the section cap
// (order 150+) can no longer paint over a hover. The hover overlay used to be
// opaque and at order 0, which is exactly how a hovered edge vanished on a
// sectioned or transparent body while the selected one beside it stayed.
// `depthTest: false` alone is not "on top" (see the band table in
// utils/core/partColors): the caller states RENDER_ORDER_HIGHLIGHT on the
// drawn object, or a remounted body's newer material would tie-break over it.
export function overlayLineMaterialProps(color: ColorRepresentation) {
  return {
    color,
    linewidth: EDGE_HIGHLIGHT_LINE_WIDTH,
    depthTest: false,
    transparent: true,
  }
}

// ─── sketch entity render layering ───
// Single source of truth for the z-ordering (Three.js renderOrder) and depth
// behaviour of a sketch entity, given its interaction state. There are exactly
// three layers, and the result is ALWAYS explicit, never undefined.
//
// Why explicit matters: a drei <Line> keeps one persistent LineMaterial/Line2
// for its lifetime. Passing `undefined` for depthTest/renderOrder does not
// restore the default, it leaves whatever was last applied. Expressing "normal"
// as undefined therefore makes the state sticky (a line that went on-top while
// selected stayed on-top after deselect). Returning concrete values means every
// transition, in any direction, fully resets the layer.
//
//   selected           -> above the B-rep, at the edit layer (hover does not move it)
//   hovered            -> top of everything (above other editing lines too)
//   editing only       -> above the B-rep, at the edit layer
//   visible only       -> depth-tested at its plane (clipped by solids in front)
//
// Every state is transparent, at opacity 1. The sketch area fill is a transparent
// polygon along the centre of the boundary lines, so an opaque line always loses
// the half of its width under the fill: three draws the whole opaque list before
// the transparent one, and renderOrder cannot cross that boundary. Putting the
// lines and dots in the same sorted pass as the fill is what makes the explicit
// order below load-bearing. Alpha 1 means no visual change on its own.
export interface EntityLayerState {
  isEditing?: boolean
  selected?: boolean
  hovered?: boolean
  hinted?: boolean
}

export function entityRenderLayer(
  { isEditing = false, selected = false, hovered = false, hinted = false }: EntityLayerState,
): { depthTest: boolean; renderOrder: number; transparent: true } {
  const state = highlightState(selected, hovered, hinted)
  if (state === 'selected') return { depthTest: false, renderOrder: RENDER_ORDER_EDITING, transparent: true }
  if (state === 'hovered') return { depthTest: false, renderOrder: RENDER_ORDER_HIGHLIGHT, transparent: true }
  // A hinted sketch line would sit inside the body it built, so it needs the
  // edit layer to be seen at all. The consumed-sketch relation is tree-only now,
  // so no current rule reaches this state for a sketch line; the layer stays
  // part of the shared highlight table. Hinted B-rep faces are not lifted: they
  // stay depth-tested.
  if (isEditing || state === 'hinted' || state === 'hinted-failed') {
    return { depthTest: false, renderOrder: RENDER_ORDER_EDITING, transparent: true }
  }
  return { depthTest: true, renderOrder: RENDER_ORDER_DEFAULT, transparent: true }
}

// ─── sketch area fill layering ───
// One layer for every area polygon. An area's outline is not a separate line:
// the fill's edge coincides with the sketch entity drawn along it, and that
// entity sits at the polygon's centre line. The fill therefore has to be the
// first thing in the sorted pass, below every entity layer, and it must not
// write depth, or the lines drawn after it at the same z would be cut. It still
// depth-tests, so a solid body in front still hides it.
export interface SketchFillLayer {
  depthTest: true
  depthWrite: false
  transparent: true
  renderOrder: number
}

export function sketchFillRenderLayer(): SketchFillLayer {
  return {
    depthTest: true,
    depthWrite: false,
    transparent: true,
    renderOrder: RENDER_ORDER_SKETCH_FILL,
  }
}

// ─── dimension render layering ───
// Dimensions only exist on the sketch being edited, so they ride the same
// overlay layer as the sketch's own entities. depthTest: false alone is not
// "on top": three sorts the opaque pass by renderOrder and only breaks a tie on
// material.id, so a dimension whose material was created before a body's (the
// shape every body remount during a solve produces) is drawn first and the body
// paints over it. The explicit renderOrder outranks the body whatever the
// material creation order happened to be.
export function dimensionRenderLayer(): { depthTest: false; renderOrder: number } {
  return { depthTest: false, renderOrder: RENDER_ORDER_EDITING }
}

// ─── body mark selection ───
// Whether a body counts as selected, which is the one input both its surface
// look and its wireframe mark read. Keeping it in one function is what stops
// the two layers from disagreeing about a body that is both selected and
// doomed.
//
// A pick chip's mirror is not a selection. While a pick field is armed, the
// chip copies the values it already holds into the normal selection
// (`syncChipSelection`), so during the very session that shows a doomed body
// the body is chip-owned by definition. Letting that claim outrank the removal
// mark painted the doomed wireframe white exactly when the user was choosing
// what the edit takes; opening the feature later through Edit has no armed
// field, which is why the same preview looked right there.
//
// A click the user made is never chip-owned, so a genuinely selected doomed
// body still brightens. That keeps the "click again to un-pick" affordance the
// precedence was written for.
export function partMarkSelected({
  partId,
  normalSelection,
  chipOwnedSelection,
  editReferences,
  editReferenceParts,
  doomed = false,
}: {
  partId: string
  normalSelection: ReadonlySet<string>
  chipOwnedSelection: ReadonlySet<string>
  // The open feature's derived pick set. A body it names highlights like an
  // armed chip's mirror, so the doomed rule treats it the same way.
  editReferences?: ReadonlySet<string>
  // The same references resolved through the body stores, so a feature-level
  // ref such as `@ex1` lights every body that feature made.
  editReferenceParts?: ReadonlySet<string>
  doomed?: boolean
}): boolean {
  const id = '@' + partId
  if (normalSelection.has(id)) return !(doomed && chipOwnedSelection.has(id))
  if (doomed) return false
  return editReferences?.has(id) === true || editReferenceParts?.has(partId) === true
}

// ─── body surface look ───
// The one place that decides how a solid body is drawn. Three inputs can each
// claim the surface, so the precedence has to be stated somewhere rather than
// fall out of the order of a ternary chain:
//
//   selected (by the user) > doomed > the part's own colour
//
// Selection wins because it answers "what am I acting on", which is what the
// user asked for most recently. A chip's mirror of its own value is not that
// selection (see partMarkSelected). The removal mark answers "what is this
// edit about to take away" and outranks the part colour, which only carries
// identity.
//
// It returns the WHOLE surface, not just the colour, because "one look for
// every removal" is a claim about the rendered pixels: a doomed body still
// wearing its own transmission=1 (glass) or metalness=1 reads as a completely
// different material and washes the mark out. Deciding the colour here and
// leaving the other four to the caller would make that claim false at exactly
// the point it is supposed to hold.
export interface PartSurfaceState {
  selected?: boolean
  doomed?: boolean
  color?: string
  transparency?: number
  metalness?: number
  roughness?: number
  transmission?: number
  finish?: PartFinish | null
}

export interface PartSurfaceLook {
  color: string
  transparency: number
  metalness: number
  roughness: number
  transmission: number
  finish: PartFinish | null
}

export function partSurfaceLook({
  selected = false,
  doomed = false,
  color,
  transparency = 0,
  metalness = 0,
  roughness = DEFAULT_PART_ROUGHNESS,
  transmission = 0,
  finish = null,
}: PartSurfaceState): PartSurfaceLook {
  if (doomed) {
    return {
      // The face goes fully see-through so the doomed body stops obscuring
      // what survives; the removal mark moves to the wireframe, which Part3D
      // paints in the removal colour. Selection still claims the surface so the "click again
      // to un-pick" affordance stays defined -- the visible half of it is the
      // wireframe brightening to the selected edge colour.
      color: selected ? COLOR_PART_SELECTED : COLOR_PART_REMOVED,
      transparency: 1,
      metalness: 0,
      roughness: DEFAULT_PART_ROUGHNESS,
      transmission: 0,
      finish: null,
    }
  }
  return {
    color: selected ? COLOR_PART_SELECTED : (color || COLOR_PART_DEFAULT),
    transparency,
    metalness,
    roughness,
    transmission,
    finish: finish ?? null,
  }
}

// Every other colour that can share the 3D scene with a doomed body. The
// removal mark must not be mistakable for any of them -- COLOR_ERROR above all,
// which paints sketch entities in the same viewport whenever the active sketch
// is overconstrained. COLOR_PREVIEW_EDGE is deliberately absent: by user
// decision it IS the mark hue, so guarding against it would fail on distance 0.
// Both non-violet selection hues are present: the preview shares a scene with
// the picks of the edit it previews (the chip pink outside a sketch), which is
// why it left the pick pink. COLOR_SELECTED_SKETCH is deliberately absent: it is
// this very hue, so a guard against it would always fail on distance 0.
const SCENE_COLORS_AGAINST_REMOVED = [
  COLOR_PART_DEFAULT, COLOR_PART_SELECTED, COLOR_PART_EDGE, COLOR_PART_EDGE_SEL,
  COLOR_ERROR, COLOR_SOLVED, COLOR_FULLY_CONSTRAINED, COLOR_INACTIVE,
  COLOR_HOVER, COLOR_SELECTED, COLOR_SELECTED_EDITING, COLOR_CONSTRAINT_HOVER,
  COLOR_HINT, COLOR_PREVIEW, COLOR_PROJECTED, COLOR_SNAP,
] as const

export const REMOVED_COLOR_MIN_DISTANCE = 50

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function nearestRival(color: string, rivals: readonly string[]): { nearest: string; distance: number } {
  const [r, g, b] = rgb(color)
  let nearest = ''
  let distance = Infinity
  for (const other of rivals) {
    const [r2, g2, b2] = rgb(other)
    const d = Math.hypot(r - r2, g - g2, b - b2)
    if (d < distance) { distance = d; nearest = other }
  }
  return { nearest, distance }
}

/** Smallest RGB distance from COLOR_BODY_REMOVED to any other scene colour. */
export function partRemovedColorIsDistinct(): { nearest: string; distance: number } {
  return nearestRival(COLOR_PART_REMOVED, SCENE_COLORS_AGAINST_REMOVED)
}

// The colours a hint must never be mistaken for: the two stronger highlights,
// the removal mark, and the default body fill. The hinted face colour is the
// body colour blended toward COLOR_HINT, which is the one value the viewport
// actually paints; the line colour is COLOR_HINT at full strength.
export const HINT_COLOR_MIN_DISTANCE = 40

const HINT_RIVALS = [
  COLOR_HOVER, COLOR_SELECTED, COLOR_SELECTED_EDITING, COLOR_PART_REMOVED, COLOR_PART_DEFAULT, COLOR_HINT_FAILED,
] as const

/** How far the hinted face fill and the hinted line colour sit from every
 *  stronger highlight and from the default body. Shared constants, not
 *  screenshots: R3F tone-mapping is not what the tree's CSS reads either. */
export function hintColorsAreDistinct(): {
  face: { nearest: string; distance: number }
  line: { nearest: string; distance: number }
} {
  return {
    face: nearestRival(blendToward(COLOR_PART_DEFAULT, COLOR_HINT, HINT_BLEND), HINT_RIVALS),
    line: nearestRival(COLOR_HINT, HINT_RIVALS),
  }
}

// The failure tier keeps the same shape of guard, measured against the states
// that outrank it plus the plain hint it sits beside. COLOR_ERROR is deliberately
// absent: a refused pick and an overconstrained sketch entity are two marks for
// "the solve could not do this", so they may share a red family.
export const FAILED_HINT_COLOR_MIN_DISTANCE = 40

const FAILED_HINT_RIVALS = [
  COLOR_HOVER, COLOR_SELECTED, COLOR_SELECTED_EDITING, COLOR_HINT, COLOR_PART_REMOVED, COLOR_PART_DEFAULT,
] as const

export function failedHintColorsAreDistinct(): {
  face: { nearest: string; distance: number }
  line: { nearest: string; distance: number }
} {
  return {
    face: nearestRival(blendToward(COLOR_PART_DEFAULT, COLOR_HINT_FAILED, HINT_BLEND), FAILED_HINT_RIVALS),
    line: nearestRival(COLOR_HINT_FAILED, FAILED_HINT_RIVALS),
  }
}

// The constraint-hover pink is the mutation token, so it shares a sketch scene
// with the selection violet, the relation hint, hover white and both error
// reds. The nearest claimant is COLOR_ERROR at about 82 RGB units: a hovered
// constraint and an unsatisfied sketch must not read as one state. The in-edit
// pick pink (COLOR_SELECTED_EDITING) is the nearest pink-family sibling at
// about 131, still far enough that a hover never reads as that pick.
export const CONSTRAINT_HOVER_COLOR_MIN_DISTANCE = 70

const CONSTRAINT_HOVER_RIVALS = [
  COLOR_SELECTED_SKETCH, COLOR_HINT, COLOR_HOVER, COLOR_SELECTED, COLOR_SELECTED_EDITING,
  COLOR_ERROR, COLOR_ERROR_DEEP, COLOR_CONSTRAINT_AT_EXTREME, COLOR_PART_REMOVED,
] as const

/** How far the constraint-hover pink sits from every state it shares a sketch
 *  with. Shared constants, not screenshots: R3F tone-maps the canvas, but the
 *  mark is drawn past that transform, so the hex is the screen colour. */
export function constraintHoverColorIsDistinct(): { nearest: string; distance: number } {
  return nearestRival(COLOR_CONSTRAINT_HOVER, CONSTRAINT_HOVER_RIVALS)
}

// Hit detection & collision geometry
export const POINT_VIS_PIXELS = 4

// Radius of the dot a sketch point draws, in CSS pixels. The point layer marks
// a single device pixel, so its ID window is the dot's whole catch radius; the
// invariant test in picking/__tests__/pickReach.test.ts keeps this at or below
// the pick reach, or the user aims at the rim and gets nothing. The value lives
// with the shared sketch point table in the pure utils leaf.
export { SKETCH_POINT_DOT_RADIUS_PX } from '@/utils/geometry/sketchPointGroups'

// Click-vs-drag disambiguation: pointer moves smaller than this (in screen pixels)
// are treated as pure clicks and do not emit geometry mutations. Defined in the
// utils leaf so the headless gesture logic does not import the UI tree.
export { CLICK_THRESHOLD_PX } from '@/utils/pointerAbstraction'

// Visualization
export { ARC_SEGMENTS } from '@/utils/geometry/arcSegments'

// Tiny z-offset used to lift dimension labels, constraint icons, and entity
// markers above the sketch plane (z=0) so they render on top without z-fighting.
export const LABEL_Z_OFFSET = 0.001

// Construction geometry dashes are 1.5x the shared DashedLine default (7.5px);
// the gap keeps that default (4.5px) so only the dashes read longer.
export const CONSTRUCTION_DASH_PX = 11.25
