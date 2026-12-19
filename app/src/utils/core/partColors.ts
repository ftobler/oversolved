// 3D body colors
export const COLOR_PART_DEFAULT  = '#6ab59b'
export const PART_COLOR_PALETTE = ['#6AB59B', '#A8D5FF', '#B8E8C8', '#FFD6A5', '#F7C6C7', '#D4C7FF', '#FEE6A8', '#CDE7F0', '#F6C7A8', '#FFE29B', '#000000', '#222222',  '#444444', '#666666', '#888888', '#AAAAAA', '#CCCCCC', '#EEEEEE', '#FFFFFF']  // extended palette with more grayscale options
export const COLOR_PART_EDGE     = '#eeeeee'
export const COLOR_PART_SELECTED = '#b5a16a'
export const COLOR_PART_EDGE_SEL = '#ffffff'
export const DEFAULT_PART_ROUGHNESS = 0.7


// Geometry color palette
export const COLOR_SOLVED = '#0288d1'  // darker blue for underconstrained
export const COLOR_FULLY_CONSTRAINED = '#ffffff'  // white for fully constrained
export const COLOR_ERROR = '#ef5350'
// The deeper error red: the constraints the solve blamed for an unsatisfied
// sketch sit inside the all-red mark, one shade down so the culprits are
// findable without hunting the whole red sketch. Deliberately the same hue
// family as COLOR_ERROR, only darker, so it reads as "this one" rather than as
// a different state.
export const COLOR_ERROR_DEEP = '#b71c1c'
// A constraint at an arc's extreme: the solve is satisfied, yet the dimension
// only repeats the arc's radius and cannot hold the angle, so the sketch leaves
// one rotation free. A cool blue keeps it apart from the culprit's red (a failed
// solve) and the redundant tile's amber (a measurement): it is a warning, not
// either of those.
export const COLOR_CONSTRAINT_AT_EXTREME = '#29b6f6'
export const COLOR_INACTIVE = '#3a4048'
export const COLOR_HOVER = '#ffffff'
// Selection takes one of three hues, by what is open (user, 2026-12-05, and
// 2026-12-10 for the sketch violet). Inside a feature edit a pick is an input to
// it and wears the pink of the chip it becomes (`--mutation-light`); inside a
// sketch it wears the preview violet, because a sketch has no pick chips for its
// entities, so the chip pink has nothing to match there and the user asked for
// the preview outline's own violet; outside, selection is orange (`--pick`),
// never blue, which the relation hint and the part palette already claim. Every
// painter asks `selectionColor`, so the three can never split between
// primitives; `viewportSelectionHue.test.ts` pins them against tokens.css.
// Inside an open mate editor the first reference (A) keeps the edit pink and
// reference B takes COLOR_MATE_REF_B, chips, entities and orbs alike (user,
// 2026-12-15), so the two picks of one mate read apart.
export const COLOR_SELECTED = '#ff9800'
export const COLOR_SELECTED_EDITING = '#ff8fd0'
// Reference B of an open mate editor: violet-blue, the partner to the pick pink
// (user, 2026-12-15). Bluer than the sketch preview violet, and clear of the
// hint cyan, hover white, pick orange, error red and the part palette;
// `viewportSelectionHue.test.ts` pins it against --mate-ref-b and those rivals,
// and its white chip label stays readable at 4.8:1.
export const COLOR_MATE_REF_B = '#5b63e8'

/** What a selection is drawn for: nothing open, a feature edit (its picks
 *  become chips of that pink), or an open sketch (violet, no chips). */
export type SelectionContext = 'none' | 'feature' | 'sketch'

export function selectionColor(context: SelectionContext): string {
  return context === 'sketch' ? COLOR_SELECTED_SKETCH
    : context === 'feature' ? COLOR_SELECTED_EDITING
    : COLOR_SELECTED
}
// The relation hint: a third, weaker state meaning "this is related to what you
// selected". Cyan is the vocabulary the assembly cross-highlight already used for
// its `.related` rows, so the tree and the viewport now speak one colour. It has
// to stay clear of hover white, selection orange, the violet sketch selection and
// the default body green; `hintColorsAreDistinct` pins that distance.
export const COLOR_HINT = '#4fc3f7'
// The failure tier of the relation hint: a pick the modifier resolved but the
// last solve refused. It is the error red the pick chip's failed fill is mixed
// from (`.feature-pick-chip-item.failed`, `--error-chip`), so the chip and the
// viewport name one fault. It sits BELOW selection and hover: while a field is armed its picks
// read as selection, and the mark is what an unarmed row or an open editor
// shows. `failedHintColorsAreDistinct` pins its distance from the stronger
// states and from the plain hint.
export const COLOR_HINT_FAILED = '#f44336'
// The colour a hovered constraint tile paints its geometry: the mutation pink,
// the same --mutation token the tile's own hover fill wears, so the tile and the
// line it points at read as one thing. A test reads tokens.css and pins the two
// equal; `constraintHoverColorIsDistinct` keeps it clear of the sketch violet,
// the hint cyan, hover white and the error reds.
export const COLOR_CONSTRAINT_HOVER = '#b73d87'
export const COLOR_PREVIEW = '#aaaaaa'
// The edge-only preview overlay: what the open edit will add. Violet, moved off
// the earlier pink #bb5be1 when picks inside an edit turned pink: the two share
// a scene and differed only in lightness (RECONCILE, 2026-12-05). It is also the
// sketch selection ink below. The removal mark shares it too, so
// `partRemovedColorIsDistinct` keeps it apart from the orange pick and the chip
// pink (the sketch hue is deliberately the same value and cannot be guarded).
export const COLOR_PREVIEW_EDGE = '#a878ff'
// The sketch's selection ink IS the preview wire's, by user decision: the same
// violet marks the geometry the open edit will add and the geometry the user is
// picking inside a sketch. One token, one screen colour, so the selected line
// and the preview outline cannot drift apart when the violet is re-hued. A
// sketch and a feature preview are never open at once (one open edit), so the
// two meanings cannot meet on screen; the pink stays for feature edits, whose
// picks become chips.
export const COLOR_SELECTED_SKETCH = COLOR_PREVIEW_EDGE
// The mark of a body the edit in the editor is about to consume (delete_body,
// a boolean that swallows its tool). It lives on the doomed body's WIREFRAME:
// the face is drawn fully transparent, so the edges are what show which body is
// leaving. One look for every removal, no per-body variants. The hue IS the
// preview overlay's, by user decision: the colour that previews what the edit
// adds is exactly what the edit will take away. It still has to stay clear of
// the palette's other claimants, COLOR_ERROR above all, which paints sketch
// entities in the same scene while an active sketch is on screen, and the
// selected/edge whites. `partRemovedColorIsDistinct` pins that distance.
//
// The doomed FACE is always fully transparent, so there is no transparency
// band to floor or ceiling: the wireframe is the mark and stays visible
// whatever the part was styled at, while the face never obscures what survives.
export const COLOR_PART_REMOVED = COLOR_PREVIEW_EDGE
export const COLOR_PROJECTED = '#ffca28'  // amber for projected/reference geometry
export const COLOR_SNAP = '#aaaaaa'  // snap indicator during drag (same hue as preview by default)

// Render order (higher = renders on top)
// The sketch area fill is the one layer below everything else: its polygon runs
// along the centre of the boundary lines, so it must be painted before they are.
// Negative on purpose, so every entity layer (idle 0 included) stays above it.
export const RENDER_ORDER_SKETCH_FILL = -1
export const RENDER_ORDER_DEFAULT = 0
export const RENDER_ORDER_EDITING = 10
export const RENDER_ORDER_HIGHLIGHT = 999
// Overlays that draw THROUGH a body must state their order, never inherit it.
// three's opaque pass sorts by renderOrder and only breaks a tie on material.id
// (r183 painterSortStable), so two layers at the default order are drawn in the
// order their materials happened to be created. A body remounted after the
// overlay (Hide/Show, a shading toggle, a section, an analysis mode) mints a
// newer material and paints over it. One band per purpose: the section cap
// fills between the bodies and the highlights, manipulators draw over the
// highlight they sit inside, and their held-handle emphasis sits one above.
export const RENDER_ORDER_SECTION_CAP = 150
// The latched anchor ball draws one band above the resting orbs it overlaps
// at a corner, while staying below the manipulators beside it.
export const RENDER_ORDER_ANCHOR_HOVER = 999.5
export const RENDER_ORDER_GIZMO = 1000
export const RENDER_ORDER_GIZMO_EMPHASIS = 1001
// The collision/ID debug pass is the last word, above every overlay.
export const RENDER_ORDER_ID_DEBUG = 9999

// Shared edge highlight line width so Part Editor and Assembly mode read the same
export const EDGE_HIGHLIGHT_LINE_WIDTH = 3

export const HOVER_BLEND = 0.4  // how much white to blend into the body color on hover (0 = body color, 1 = white)
// How far a hinted face's fill moves from the body colour toward COLOR_HINT.
// Faces keep the body's identity and only read as related; thin sketch lines use
// the full hint colour because a 0.3 blend on a 1px line is invisible.
export const HINT_BLEND = 0.45

/** Returns a hex color that blends `baseColor` toward `targetColor` by `factor`. */
export function blendToward(baseColor: string, targetColor: string, factor: number): string {
  const [r, g, b] = hexChannels(baseColor)
  const [tr, tg, tb] = hexChannels(targetColor)
  const mix = (from: number, to: number) => Math.round(from + (to - from) * factor)
  return `#${toHex(mix(r, tr))}${toHex(mix(g, tg))}${toHex(mix(b, tb))}`
}

/** Returns a hex color that blends `baseColor` with white by `factor`. */
export function blendWhite(baseColor: string, factor: number = HOVER_BLEND): string {
  return blendToward(baseColor, '#ffffff', factor)
}

function hexChannels(color: string): [number, number, number] {
  const n = parseInt(color.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function toHex(channel: number): string {
  return Math.max(0, Math.min(255, channel)).toString(16).padStart(2, '0')
}

export function normalizeHexColor(color: string | undefined): string | null {
  if (!color) return null
  const trimmed = color.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toUpperCase()
  return null
}
