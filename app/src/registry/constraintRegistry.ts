// PURE LOGIC -- no Three.js, no React refs, no R3F hooks.
// This file must be importable in a plain vitest test without a DOM.
// See docs/viewport.md "Layer Contracts" and feature/feature_headless_viewport.md.
import { parseSelectionId } from '@/utils/query/selectionId'
import { segmentsAreParallel } from '@/utils/geometry/segmentGeometry'
import { narrowCommandName, type CommandName } from '@/utils/core/commandNames'

// ─── Constraint Registry, single source of truth for all sketch constraints ───
//
// Every constraint recognised by the solver is listed here exactly once.
// Toolbar buttons, keyboard shortcuts, icon mapping, dimension-tool detection,
// and documentation pages are all derived from this registry.
//
// To add a new constraint:
//   1. Add an entry to CONSTRAINTS below.
//   2. Add render logic in utils/geometryMapping.ts  (computeConstraintRender).
//   3. Add solver residual in the WASM kernel  (sketch solver), or a lowering
//      in wasm-kernel/partDocToSketches.ts named in its LOWERED_KINDS set.
//      registry.test.ts fails a kind that has neither, so a kind cannot ship
//      inert the way colinear did.
//   4. Optionally add an SVG icon in assets/icons/.

// ─── Constraint definition ───

export interface ConstraintDef {
  // Solver kind string, the canonical name the document and the solver share.
  kind: string

  // Human-readable label shown in the toolbar tooltip and docs.
  label: string

  // One-line description for auto-generated documentation.
  description: string

  /**
   * Grouping for toolbar layout:
   *   - "geometric"   → symbol constraints (horizontal, coincident, …)
   *   - "dimensional"  → constraints that carry a numeric value (length, radius, …)
   */
  category: 'geometric' | 'dimensional'

  // Whether the constraint stores a numeric `value` (dimensions do).
  hasValue: boolean

  /**
   * Whether a dimension of this kind may be authored as a driven reference
   * measurement (`PartConstraint.driven`). The registry owns the capability so
   * the applier, the drive boundary and the document reader cannot disagree
   * about which kinds can measure without constraining.
   */
  drivable?: boolean

  /**
   * The dimension editor's leading icon when it differs from the dimension
   * tool's. Only the angular dimension sets it: the toolbar's dimension glyph
   * stands for every linear size. `undefined` falls back to
   * `DIMENSION_TOOL_ICON` (stores/dimensionEditor `dimensionEditorIcon`).
   */
  dimensionIcon?: string

  /**
   * How selection targets map to PartConstraint fields:
   *   - "target"   → single entity/vertex → `target`
   *   - "a_b"      → two entities/vertices → `a`, `b`
   *   - "midpoint" → special (line+point or 3 vertices)
   *   - "targets"  → any number of whole entities → `refs` (the group)
   */
  refPattern: 'target' | 'a_b' | 'midpoint' | 'targets'

  /**
   * How many operands the constraint takes. The single arity source: the
   * add-time rule, the editor command, the applier and the solve lowering all
   * read it through `constraintOperandProblem`/`constraintOperandArity`.
   *   - "one"         → exactly one (a size dimension, fixed, projection)
   *   - "pair"        → exactly two (coincident, parallel, an a_b dimension)
   *   - "one_or_pair" → one line or two points (horizontal, vertical)
   *   - "own"         → the kind's own shape rule owns the count (midpoint,
   *                     group, colinear)
   * Every registry kind must declare one; an unresolved kind would fall back to
   * "at least one" and could store a pair row the solver has no residual for.
   */
  operands: 'one' | 'pair' | 'one_or_pair' | 'own'

  /**
   * The render kind returned by computeConstraintRender.
   * Used to look up the correct icon for on-canvas display.
   *   - Symbols: "symbol_h", "symbol_v", "symbol_coincident", …
   *   - Dimensions: "dim_linear", "dim_radius", "dim_diameter", "dim_angle"
   */
  renderKind: string

  /**
   * Icon filename (without path or extension) placed in assets/icons/.
   * Used for the constraint symbol on the canvas.
   * `undefined` means no icon (e.g. angle, which renders as a dimension arc).
   */
  symbolIcon?: string

  /**
   * Icon filename for the toolbar button.
   * `undefined` means the constraint has no dedicated toolbar button
   * (it may still be accessible via the dimension tool or code editor).
   */
  toolbarIcon?: string

  /**
   * Keyboard shortcut (single lowercase key, no modifiers).
   * `undefined` means no shortcut.
   */
  shortcut?: string

  /**
   * If true, this constraint is shown as a direct toolbar button.
   * If false, it may only be reachable via the dimension tool or the code editor.
   */
  showInToolbar: boolean

  /**
   * Whether the constraint is wired end to end (store applyConstraint, solver
   * residual, render). When false the toolbar button shows a "Not Implemented"
   * toast. Defaults to true: a missing `shortcut` only means the constraint is
   * not bound to a key, never that it is unimplemented.
   */
  implemented?: boolean

  /**
   * Allowed entity-kind combinations for this constraint's entity operands, as a
   * list of groups. The constraint is rejected before it reaches the solver (see
   * applyConstraint) unless every `entity:` operand's kind belongs to one common
   * group. Vertex/point targets are unaffected. Examples:
   *   - parallel:  [['line']]                  -- both operands must be lines
   *   - concentric:[['arc', 'circle', 'ellipse']] -- any mix of curves with a centre
   *   - equal:     [['line'], ['arc','circle']] -- two lines (length) OR two
   *                                                curves (radius), never mixed
   * Constraints whose operands are heterogeneous by design (tangent = a line
   * and a curve, or two curves) leave this undefined; their solver residuals
   * handle the kinds, and tangent carries an explicit pair table in
   * utils/constraintApplicability.ts.
   * `undefined` means no entity-kind restriction.
   */
  entityKindGroups?: readonly (readonly string[])[]
}

// ─── Registry ───

/**
 * The dimension tool's toolbar glyph, the dimension editor's fallback icon.
 * Declared here rather than read from `TOOL_DEFS` because a store cannot import
 * the component tree; `dimensionAngleIcon.test.ts` keeps the two in agreement.
 */
export const DIMENSION_TOOL_ICON = 'constraint-dimension'

export const CONSTRAINTS: readonly ConstraintDef[] = [
  // ─── Geometric constraints ───

  {
    kind: 'horizontal',
    label: 'Horizontal',
    description: 'Constrains a line segment to be horizontal, or two points to share the same Y coordinate.',
    category: 'geometric',
    hasValue: false,
    refPattern: 'target',  // single line (target) or two points (a/b), overloaded
    operands: 'one_or_pair',
    renderKind: 'symbol_h',
    symbolIcon: 'constraint-horizontal',
    toolbarIcon: 'constraint-horizontal',
    shortcut: 'h',
    showInToolbar: true,
  },
  {
    kind: 'vertical',
    label: 'Vertical',
    description: 'Constrains a line segment to be vertical, or two points to share the same X coordinate.',
    category: 'geometric',
    hasValue: false,
    refPattern: 'target',  // single line (target) or two points (a/b), overloaded
    operands: 'one_or_pair',
    renderKind: 'symbol_v',
    symbolIcon: 'constraint-vertical',
    toolbarIcon: 'constraint-vertical',
    shortcut: 'v',
    showInToolbar: true,
  },
  {
    kind: 'coincident',
    label: 'Coincident',
    description: 'Forces two points to occupy the same location.',
    category: 'geometric',
    hasValue: false,
    refPattern: 'a_b',
    operands: 'pair',
    renderKind: 'symbol_coincident',
    symbolIcon: 'constraint-coincident',
    toolbarIcon: 'constraint-coincident',
    shortcut: 'c',
    showInToolbar: true,
  },
  {
    kind: 'concentric',
    label: 'Concentric',
    description: 'Forces two circles, arcs or ellipses to share the same center point.',
    category: 'geometric',
    hasValue: false,
    refPattern: 'a_b',
    operands: 'pair',
    renderKind: 'symbol_concentric',
    symbolIcon: 'constraint-concentric',
    toolbarIcon: 'constraint-concentric',
    showInToolbar: true,
    // An ellipse's params 0..1 are its centre too, and the solver's concentric
    // gate accepts it (residuals/mod.rs `has_center`). Excluding it dropped a
    // concentric the moment a projected circle tilted to an ellipse.
    entityKindGroups: [['arc', 'circle', 'ellipse']],
  },
  {
    kind: 'equal_length',
    label: 'Equal',
    description: 'Forces two line segments to have the same length.',
    category: 'geometric',
    hasValue: false,
    refPattern: 'a_b',
    operands: 'pair',
    renderKind: 'symbol_equal',
    symbolIcon: 'constraint-equal',
    toolbarIcon: 'constraint-equal',
    shortcut: 'e',
    showInToolbar: true,
    // Two lines compare length; two circles/arcs compare radius. A line vs a
    // curve has no shared measure, so it is rejected.
    entityKindGroups: [['line'], ['arc', 'circle']],
  },
  {
    kind: 'parallel',
    label: 'Parallel',
    description: 'Forces two line segments to be parallel.',
    category: 'geometric',
    hasValue: false,
    refPattern: 'a_b',
    operands: 'pair',
    renderKind: 'symbol_parallel',
    symbolIcon: 'constraint-parallel',
    toolbarIcon: 'constraint-parallel',
    // No shortcut on purpose: `p` is toggle_plane_visibility. Do not put it back.
    // CONSTRAINT_SHORTCUTS is spread after CORE_KEYMAP when KEYMAP is built, so a
    // `shortcut: 'p'` here would not be harmlessly ignored, it would take the key
    // away from plane visibility. Parallel stays toolbar-only until a free
    // mnemonic is picked for it.
    showInToolbar: true,
    entityKindGroups: [['line']],  // parallel is defined for line directions only
  },
  {
    kind: 'normal',
    label: 'Normal',
    description: 'Forces a line to be perpendicular to another line or to the tangent of an arc at its endpoint.',
    category: 'geometric',
    hasValue: false,
    refPattern: 'a_b',
    operands: 'pair',
    renderKind: 'symbol_normal',
    symbolIcon: 'constraint-square',
    toolbarIcon: 'constraint-square',
    shortcut: 'n',
    showInToolbar: true,
  },
  {
    kind: 'tangent',
    label: 'Tangent',
    description: 'Forces two curves to be tangent: a line to a circle, arc or ellipse, a line to a spline where a coincident joins them, or a circle, arc or spline end to another at their shared point.',
    category: 'geometric',
    hasValue: false,
    refPattern: 'a_b',
    operands: 'pair',
    renderKind: 'symbol_tangent',
    symbolIcon: 'constraint-tangent',
    toolbarIcon: 'constraint-tangent',
    shortcut: 't',
    showInToolbar: true,
  },
  {
    kind: 'midpoint',
    label: 'Midpoint',
    description: 'Forces a point to lie at the midpoint of a line segment. Supports axis restriction (X only, Y only, or both).',
    category: 'geometric',
    hasValue: false,
    refPattern: 'midpoint',
    operands: 'own',
    renderKind: 'symbol_midpoint',
    symbolIcon: 'constraint-midpoint',
    toolbarIcon: 'constraint-midpoint',
    shortcut: 'm',
    showInToolbar: true,
  },
  {
    kind: 'fixed',
    label: 'Fixed',
    description: 'Pins a point to its current (or specified) X/Y coordinates.',
    category: 'geometric',
    hasValue: false,
    refPattern: 'target',
    operands: 'one',
    renderKind: 'symbol_fixed',
    symbolIcon: 'constraint-fixed',
    toolbarIcon: 'constraint-fixed',
    // No key: `f` is Home in every part mode (user decision), so Fixed is the
    // toolbar button only.
    showInToolbar: true,
  },
  {
    kind: 'group',
    label: 'Group',
    description: 'Glues the selected entities into their current shape; the group can still move and rotate. Delete the constraint to edit the entities freely.',
    category: 'geometric',
    hasValue: false,
    refPattern: 'targets',
    operands: 'own',
    renderKind: 'symbol_group',
    symbolIcon: 'constraint-group',
    toolbarIcon: 'constraint-group',
    shortcut: 'g',
    showInToolbar: true,
  },
  {
    kind: 'colinear',
    label: 'Colinear',
    description: 'Forces two lines to be collinear (parallel and on one line), or a point to lie on the infinite line through a line segment.',
    category: 'geometric',
    hasValue: false,
    refPattern: 'a_b',
    operands: 'own',
    renderKind: 'symbol_colinear',
    symbolIcon: 'constraint-colinear',
    showInToolbar: false,
  },
  {
    kind: 'projection',
    label: 'Projection',
    description: 'Holds an entity to the projected shape and position of its source pick. Deleting the constraint frees the entity.',
    category: 'geometric',
    hasValue: false,
    refPattern: 'target',
    operands: 'one',
    renderKind: 'symbol_projection',
    symbolIcon: 'constraint-projection',
    showInToolbar: false,
  },

  // ─── Dimensional constraints ───
  // These are normally applied via the "Dimension" tool, which auto-detects
  // the correct kind based on the clicked entity type(s).

  {
    kind: 'length',
    label: 'Length',
    description: 'Sets the length of a line segment to a specific value.',
    category: 'dimensional',
    hasValue: true,
    drivable: true,
    refPattern: 'target',
    operands: 'one',
    renderKind: 'dim_linear',
    showInToolbar: false,  // accessed via Dimension tool
  },
  {
    kind: 'radius',
    label: 'Radius',
    description: 'Sets the radius of a circle or arc to a specific value.',
    category: 'dimensional',
    hasValue: true,
    drivable: true,
    refPattern: 'target',
    operands: 'one',
    renderKind: 'dim_radius',
    showInToolbar: false,
  },
  {
    kind: 'diameter',
    label: 'Diameter',
    description: 'Sets the diameter of a circle or arc to a specific value.',
    category: 'dimensional',
    hasValue: true,
    drivable: true,
    refPattern: 'target',
    operands: 'one',
    renderKind: 'dim_diameter',
    showInToolbar: false,
  },
  {
    kind: 'point_distance',
    label: 'Point Distance',
    description: 'Sets the distance between two points to a specific value.',
    category: 'dimensional',
    hasValue: true,
    drivable: true,
    refPattern: 'a_b',
    operands: 'pair',
    renderKind: 'dim_linear',
    showInToolbar: false,
  },
  {
    kind: 'point_distance_x',
    label: 'Horizontal Point Distance',
    description: 'Sets the horizontal (X) distance between two points to a specific value.',
    category: 'dimensional',
    hasValue: true,
    drivable: true,
    refPattern: 'a_b',
    operands: 'pair',
    renderKind: 'dim_linear',
    showInToolbar: false,
  },
  {
    kind: 'point_distance_y',
    label: 'Vertical Point Distance',
    description: 'Sets the vertical (Y) distance between two points to a specific value.',
    category: 'dimensional',
    hasValue: true,
    drivable: true,
    refPattern: 'a_b',
    operands: 'pair',
    renderKind: 'dim_linear',
    showInToolbar: false,
  },
  {
    kind: 'line_distance',
    label: 'Line Distance',
    description: 'Sets the perpendicular distance from a point to a line to a specific value. Between two lines it also keeps them parallel.',
    category: 'dimensional',
    hasValue: true,
    drivable: true,
    refPattern: 'a_b',
    operands: 'pair',
    renderKind: 'dim_linear',
    showInToolbar: false,
  },
  {
    kind: 'angle',
    label: 'Angle',
    description: 'Sets the angle between two line segments to a specific value (in degrees).',
    category: 'dimensional',
    hasValue: true,
    drivable: true,
    refPattern: 'a_b',
    operands: 'pair',
    renderKind: 'dim_angle',
    symbolIcon: 'constraint-angle',
    dimensionIcon: 'dimension-angle',
    showInToolbar: false,
  },
  {
    kind: 'radius_difference',
    label: 'Radius Difference',
    description: 'Sets the difference between the radii of two circles or arcs (the radial gap between concentric ones).',
    category: 'dimensional',
    hasValue: true,
    refPattern: 'a_b',
    operands: 'pair',
    renderKind: 'dim_linear',  // drawn as a radial linear gap dimension
    showInToolbar: false,  // accessed via the Dimension tool on two circles/arcs
  },
] as const

// ─── Dimension tool auto-detection ───
// When the user activates the Dimension tool and clicks entities/vertices,
// these rules determine which constraint kind to create.

export interface DimensionRule {
  // What the user clicks.
  trigger:
    | { type: 'single_entity'; entityKind: string }
    | { type: 'two_vertices' }
    | { type: 'two_lines' }
    | { type: 'two_curves' }
    | { type: 'two_entities' }
    | { type: 'mixed' }
    | { type: 'point_and_curve' }

  // The constraint kind to create.
  constraintKind: string

  // Description for documentation.
  description: string
}

export const DIMENSION_RULES: readonly DimensionRule[] = [
  {
    trigger: { type: 'single_entity', entityKind: 'line' },
    constraintKind: 'length',
    description: 'Click a line segment twice (same line) to set its length.',
  },
  {
    trigger: { type: 'single_entity', entityKind: 'arc' },
    constraintKind: 'radius',
    description: 'Click an arc to set its radius.',
  },
  {
    trigger: { type: 'single_entity', entityKind: 'circle' },
    constraintKind: 'diameter',
    description: 'Click a circle to set its diameter.',
  },
  {
    trigger: { type: 'two_vertices' },
    constraintKind: 'point_distance',
    description: 'Click two points to set the distance between them.',
  },
  {
    trigger: { type: 'two_lines' },
    constraintKind: 'angle',
    description: 'Click two line segments to set the angle between them.',
  },
  {
    trigger: { type: 'two_curves' },
    constraintKind: 'radius_difference',
    description: 'Click two circles or arcs to set the difference between their radii.',
  },
  {
    trigger: { type: 'two_entities' },
    constraintKind: 'line_distance',
    description: 'Click a line and another entity to set the perpendicular distance between them.',
  },
  {
    trigger: { type: 'mixed' },
    constraintKind: 'line_distance',
    description: 'Click a point and a line to set the perpendicular distance.',
  },
  {
    trigger: { type: 'point_and_curve' },
    constraintKind: 'point_distance',
    description: 'Click a point and a circle, arc or ellipse to set the distance to its center.',
  },
] as const

// ─── Derived lookup tables (computed once at module load) ───

// Map from constraint kind → full definition.
export const CONSTRAINT_BY_KIND: ReadonlyMap<string, ConstraintDef> =
  new Map(CONSTRAINTS.map(c => [c.kind, c]))

// Single-source gate for "is this a dimension?" questions. The registry's
// category is the classification every consumer should share: the brep
// dimension commit in usePartDoc uses it to tell a real dimension apart from a
// geometric add_constraint landing mid-gesture. An unknown kind is not a
// dimension, so it must not match.
export function isDimensionKind(kind: string): boolean {
  return CONSTRAINT_BY_KIND.get(kind)?.category === 'dimensional'
}

/** The one capability gate for a driven reference dimension. A kind outside the
 *  registry, or a dimension that cannot be measured (today `radius_difference`),
 *  is not drivable: the applier, the drive and the document reader all ask here. */
export function isDrivableConstraintKind(kind: string): boolean {
  return CONSTRAINT_BY_KIND.get(kind)?.drivable === true
}

/**
 * The one capability gate for `PartConstraint.hold`: a geometric kind carrying
 * no value, so a locally redundant satisfied add can be kept to hold a branch
 * instead of being refused. `coincident` and `fixed` stay eligible, they are
 * ordinary solver rows that can select one branch of a sketch. `group` and
 * `projection` are deliberately excluded even though the registry calls them
 * geometric: a group is sugar over authored entities with no solver row of its
 * own, and a projection pins sourced geometry, so neither has a redundancy
 * verdict worth holding. Dimensions are excluded by `hasValue`: a redundant
 * value belongs to the driven-dimension feature, not to this one.
 */
export function isHoldableConstraintKind(kind: string): boolean {
  const def = CONSTRAINT_BY_KIND.get(kind)
  return def !== undefined && def.category === 'geometric' && !def.hasValue
    && kind !== 'group' && kind !== 'projection'
}

/** The label a dimension's value editor shows, keyed by the render kind the
 *  label draws: the same words a double-clicked label uses, so a placement and
 *  an edit of the same dimension read alike. A future angular glyph that shares
 *  `dim_angle` inherits the angle wording without a second list. */
export function dimensionPromptLabel(renderKind: string): string {
  switch (renderKind) {
    case 'dim_radius': return 'radius'
    case 'dim_diameter': return 'diameter'
    // The box already states the unit (`deg`), so the words do not repeat it.
    case 'dim_angle': return 'angle'
    default: return 'dimension'
  }
}

/** The operand arity a registry kind declares, or null for a kind the registry
 *  does not own (the sugar kinds `ngon` and `dock`, which own their shapes). */
export function constraintOperandArity(kind: string): ConstraintDef['operands'] | null {
  return CONSTRAINT_BY_KIND.get(kind)?.operands ?? null
}

// The entity kinds are a closed set; only the ellipse needs more than an `s`.
const OPERAND_KIND_PLURALS: Readonly<Record<string, string>> = { ellipse: 'ellipses' }

function pluralKind(kind: string): string {
  return OPERAND_KIND_PLURALS[kind] ?? `${kind}s`
}

/** The parenthesis a pair refusal carries, built from the registry's entity-kind
 *  groups so it teaches the pick: "(two lines, or two arcs/circles)". Absent for
 *  a pair with no group (coincident between two points, a line and a curve). */
function pairOperandHint(groups: ConstraintDef['entityKindGroups']): string {
  if (!groups || groups.length === 0) return ''
  const forms = groups.map(group => `two ${group.map(pluralKind).join('/')}`)
  return ` (${forms.join(', or ')})`
}

const OPERAND_COUNT_WORDS = ['none', 'one', 'two', 'three'] as const

function operandCountWord(count: number): string {
  return OPERAND_COUNT_WORDS[count] ?? String(count)
}

/**
 * Why `kind` cannot take `count` operands, or null when it can. This is the one
 * arity source: `addConstraintProblem` (applier and drive), the editor command,
 * the applier's stored field choice and the solve lowering all read it, so a
 * pick refused at add time is one the solve would drop with the same sentence.
 *
 * The sentence names the label and the pick the kind wants. The parenthesis
 * comes from the registry's `entityKindGroups`, so an equal that compares two
 * lines or two curves says so. Kinds whose own shape rule owns the count
 * (midpoint, group, colinear) and the sugar kinds return null.
 */
export function constraintOperandProblem(kind: string, count: number): string | null {
  const def = CONSTRAINT_BY_KIND.get(kind)
  if (def === undefined) return null
  const got = operandCountWord(count)
  switch (def.operands) {
    case 'one':
      return count === 1 ? null : `${def.label} needs one operand, got ${got}`
    case 'pair':
      return count === 2
        ? null
        : `${def.label} needs two operands${pairOperandHint(def.entityKindGroups)}, got ${got}`
    case 'one_or_pair':
      return count === 1 || count === 2
        ? null
        : `${def.label} needs one or two operands, got ${got}`
    case 'own':
      return null
  }
}

// Map from render kind → icon filename (for on-canvas symbols). The sugar
// construction `ngon` is not an entry in CONSTRAINTS (it is not manually
// insertable), but its constraint still renders a read-only tile so the user
// can see and delete it -- it reuses the same icon as its toolbar tool (one icon
// per concept, not a separate constraint glyph). Offset needs no entry: it is
// stored as ordinary relationship + dimension constraints, which already render.
export const RENDER_KIND_TO_ICON: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    CONSTRAINTS
      .filter(c => c.symbolIcon)
      .map(c => [c.renderKind, c.symbolIcon!])
  ),
  symbol_ngon: 'toolbar-ngon',
  // Fallback glyph for a constraint whose specific render shape can't be built
  // (e.g. a hand-edited parallel between two circles). Keeps every constraint
  // selectable and deletable instead of vanishing. See computeConstraintRender.
  symbol_unknown: 'constraint-unknown',
}

// Hover name of an on-canvas constraint tile, keyed like RENDER_KIND_TO_ICON.
// A glyph alone did not say what it was (a stray tile could not be told from a
// real one), so the tile names its constraint and the solve verdict it carries.
const RENDER_KIND_TO_LABEL: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    CONSTRAINTS
      .filter(c => c.symbolIcon)
      .map(c => [c.renderKind, c.label])
  ),
  symbol_ngon: 'Regular polygon',
  symbol_unknown: 'Unrenderable constraint',
}

export function constraintTileLabel(
  renderKind: string,
  verdict: { superfluous?: boolean; culprit?: boolean; held?: boolean } = {},
  count?: number,
  pointCount = 0,
): string {
  // A group is one tile over N entities and M points, and the counts are the
  // one thing the glyph cannot show. They are the same rows the constraint list
  // reads.
  const base = RENDER_KIND_TO_LABEL[renderKind] ?? 'Constraint'
  let name = base
  if (renderKind === 'symbol_group') {
    const parts: string[] = []
    if (count !== undefined && count > 0) parts.push(`${count} ${count === 1 ? 'entity' : 'entities'}`)
    if (pointCount > 0) parts.push(`${pointCount} ${pointCount === 1 ? 'point' : 'points'}`)
    if (parts.length > 0) name = `${base} (${parts.join(', ')})`
  }
  if (verdict.culprit) return `${name} (conflicting)`
  // A held row is a choice to keep a branch, not a non-driver measurement. It
  // wins over a stale superfluous flag so an older solve result cannot make it
  // read as dead weight.
  if (verdict.held) return `${name} (holds configuration)`
  if (verdict.superfluous) return `${name} (redundant)`
  return name
}

// Constraints that appear as direct toolbar buttons, in display order.
export const TOOLBAR_CONSTRAINTS: readonly ConstraintDef[] =
  CONSTRAINTS.filter(c => c.showInToolbar)

// Map from keyboard shortcut → command name (for commandRegistry integration).
export const CONSTRAINT_SHORTCUTS: ReadonlyMap<string, CommandName> =
  new Map(
    CONSTRAINTS
      .filter(c => c.shortcut)
      .map(c => [c.shortcut!, narrowCommandName(`apply_${c.kind}`)])
  )

// ─── Unified dimension resolver ───
// One entry point drives every Dimension-tool click outcome. `DIMENSION_RULES`
// is the data; `resolveDimension` is the only resolver. The dimension preview
// and the store's `finalizeDimensionPlacement` call it with the accumulated
// picks: 1 pick detects single-element dims (length / radius / diameter), 2
// picks detect pair dims (point_distance, angle, line_distance, or the
// same-line-twice path to length).
//
// A vertex alone returns null -- a single point is undimensionable. Every other
// single-entity pick resolves; DimensionTool only appends picks, and the empty
// click routed to `finalizeDimensionPlacement` commits whatever the resolver
// currently says.
//
// When `sketch`+`featureId` are provided the resolver disambiguates two-line
// picks that are parallel into a `line_distance` (an angle constraint between
// parallel lines is degenerate). Without the geometry hint the table value
// `angle` is returned as before, which is the safe default for tests / contexts
// that don't have the solved sketch yet.

export interface DimensionPick {
  isVertex: boolean
  target: string
  entityKind?: string | null
  /** For a pick auto-projected from B-rep geometry: the source query it was
   *  projected from. Lets a repeat pick of the same body element find the
   *  projection made earlier in this gesture, before its solve has landed. */
  source?: string
}

export interface ResolvedDimension {
  constraintKind: string
}

// Minimal sketch shape used by the parallel check (avoids importing the full
// Sketch type into the registry layer). Entities are accessed by id; the check
// reads `start` and `end` after a runtime guard and tolerates entity kinds
// without those fields.
export type ParallelCheckSketch = Record<string, unknown>

function hasStartEnd(e: unknown): e is { start: [number, number]; end: [number, number] } {
  if (e === null || typeof e !== 'object') return false
  const o = e as { start?: unknown; end?: unknown }
  return Array.isArray(o.start) && Array.isArray(o.end)
}

// Extract the bare entity id from a selection-key target via the shared parser
// (rather than positional string splitting). Non-entity / malformed targets
// return null, so the parallel check then falls back to the default angle dim.
function entityIdOf(target: string): string | null {
  try {
    const sel = parseSelectionId(target)
    return sel.kind === 'entity' ? sel.eid : null
  } catch {
    return null
  }
}

function linesAreParallel(
  picks: readonly DimensionPick[],
  sketch: ParallelCheckSketch,
): boolean {
  if (picks.length !== 2) return false
  const [a, b] = picks
  const eaId = entityIdOf(a.target)
  const ebId = entityIdOf(b.target)
  if (!eaId || !ebId) return false
  const ea = sketch[eaId]
  const eb = sketch[ebId]
  if (!hasStartEnd(ea) || !hasStartEnd(eb)) return false
  return segmentsAreParallel(ea.start, ea.end, eb.start, eb.end)
}

// Map picks to the constraint `targets` array. Two picks on the same entity
// collapse to a single target (the same-line/arc/circle dim path); everything
// else maps one target per pick, in pick order. The live preview and the
// placement click do not call this directly: both go through
// `placedDimensionTargets`, which adds the stored operand order, so they can
// never disagree about the targets.
export function dimensionTargets(picks: readonly DimensionPick[]): string[] {
  if (picks.length === 2 && picks[0].target === picks[1].target) {
    return [picks[0].target]
  }
  return picks.map(p => p.target)
}

/** The curves a dimension measures to by their centre. */
function hasCentre(entityKind: string | null | undefined): boolean {
  return entityKind === 'circle' || entityKind === 'arc' || entityKind === 'ellipse'
}

/**
 * The targets of a point-to-point distance, with every whole circle, arc or
 * ellipse replaced by its centre vertex: the solver reads a whole arc in a point
 * slot as its start. Any other kind keeps its targets. The dimension tool and
 * the `apply_point_distance` commands both author through this.
 */
export function centreDistanceTargets(
  kind: string,
  targets: readonly string[],
  kindOf: (target: string) => string | null | undefined,
): string[] {
  if (kind !== 'point_distance' && kind !== 'point_distance_x' && kind !== 'point_distance_y') return [...targets]
  // `entity:<feature>:<id>` has its centre at `vertex:<feature>:<id>:center`.
  return targets.map(t =>
    t.startsWith('entity:') && hasCentre(kindOf(t)) ? `${t.replace(/^entity:/, 'vertex:')}:center` : t)
}

/** Which `DIMENSION_RULES` trigger a pick set names, before any geometry:
 *  the classification both the part sketcher and the drawing dimension tool
 *  share. A lone vertex, a lone entity of no known kind, a pair with neither a
 *  line nor a centre to measure to (a point and a spline, a circle and an
 *  ellipse), and any count other than one or two name none. */
export type DimensionTrigger = DimensionRule['trigger']

export function dimensionTrigger(picks: readonly DimensionPick[]): DimensionTrigger | null {
  if (picks.length === 1) {
    const [p] = picks
    if (p.isVertex || !p.entityKind) return null
    return { type: 'single_entity', entityKind: p.entityKind }
  }

  if (picks.length === 2) {
    const [a, b] = picks
    // Same entity clicked twice -> its single-entity dim (line -> length, arc
    // -> radius, circle -> diameter). A pair dim between an entity and itself
    // is degenerate, so we never fall through to a two-entity distance. The
    // entityKind must be known and equal on both picks; a null entityKind on
    // either side can't identify the entity and falls through to the generic
    // two-entity path (see DimensionTool null-entityKind bug guard).
    if (
      a.target === b.target
      && !a.isVertex && !b.isVertex
      && a.entityKind != null && a.entityKind === b.entityKind
    ) {
      return { type: 'single_entity', entityKind: a.entityKind }
    }

    const isCurve = (k?: string | null) => k === 'circle' || k === 'arc'
    // An unknown kind may still turn out to be a line; the applier judges it.
    const maybeLine = (p: DimensionPick) => p.entityKind == null || p.entityKind === 'line'
    const pointA = a.isVertex || a.entityKind === 'point'
    const pointB = b.isVertex || b.entityKind === 'point'
    if (pointA && pointB) return { type: 'two_vertices' }
    if (pointA || pointB) {
      const other = pointA ? b : a
      if (hasCentre(other.entityKind)) return { type: 'point_and_curve' }
      return maybeLine(other) ? { type: 'mixed' } : null
    }
    if (a.entityKind === 'line' && b.entityKind === 'line') return { type: 'two_lines' }
    // Two circles/arcs -> dimension the radial gap between them.
    if (isCurve(a.entityKind) && isCurve(b.entityKind)) return { type: 'two_curves' }
    return maybeLine(a) || maybeLine(b) ? { type: 'two_entities' } : null
  }

  return null
}

function sameTrigger(a: DimensionTrigger, b: DimensionTrigger): boolean {
  if (a.type !== b.type) return false
  return a.type !== 'single_entity' || (b.type === 'single_entity' && a.entityKind === b.entityKind)
}

export function resolveDimension(
  picks: readonly DimensionPick[],
  sketch?: ParallelCheckSketch,
  _featureId?: string,
): ResolvedDimension | null {
  const trigger = dimensionTrigger(picks)
  if (trigger === null) return null
  // Two parallel lines -> distance, not angle: the angle is 0/180 by
  // construction, so the angle dim has nothing to measure. Only applies when
  // sketch geometry is available.
  if (trigger.type === 'two_lines' && sketch && linesAreParallel(picks, sketch)) {
    const distRule = DIMENSION_RULES.find(r => r.trigger.type === 'two_entities')
    return distRule ? { constraintKind: distRule.constraintKind } : null
  }
  const rule = DIMENSION_RULES.find(r => sameTrigger(r.trigger, trigger))
  return rule ? { constraintKind: rule.constraintKind } : null
}
