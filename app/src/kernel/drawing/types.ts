// Shared plain-data types between the OCC Worker's drawing projection lane and
// the main thread, plus the host of `kernel/drawing/`. Nothing here imports OCC
// or the solver engine: the job's request, its reply and the DVP1 rows are all
// structured-cloneable or byte buffers.

export type Vec3 = [number, number, number]

/**
 * One projected view's frame. `dir` is the viewing direction (the direction the
 * projection rays travel, so the viewer stands at `-dir`), and `x_dir` is the
 * view's horizontal axis in model space. `x_dir` must be perpendicular to
 * `dir`; the view y axis is `-dir x x_dir` (the helper's `toViewer x xDir`).
 *
 * `algo` asks for a non-default path: exact is the default, `poly` is for a
 * source whose exact HLR is measured too slow. A view whose exact run throws a
 * non-trap error falls back to poly and carries a note either way; a trap is
 * never a fallback (the module is dead).
 */
export interface ViewFrame {
  origin: Vec3
  dir: Vec3
  x_dir: Vec3
  // The bodies or assembly instance paths this view shows, when filtered.
  // For an assembly, a body id is the compound `<instance path>/<body id>`
  // the projection's placed payload writes; an instance path matches the
  // placed table's `instancePath`.
  bodies?: readonly string[]
  instances?: readonly string[]
  algo?: 'exact' | 'poly'
  // A section view's cut plane, resolved by Rust to a model point and a
  // normal pointing toward the viewer. Absent for a normal view.
  section?: SectionFrame
  // The view's local cuts, made one after another. Never with a section.
  cuts?: readonly LocalCutFrame[]
}

/** One piece of a closed border in the view's 2D axes, model units from the
 *  model origin: two points of a straight line, or the four of a Bezier curve. */
export type BorderPiece = readonly (readonly [number, number])[]

export interface LocalCutFrame {
  // A point on the plane the cut goes down to, and the way to the viewer.
  origin: Vec3
  normal: Vec3
  // The pieces in order, each starting where the one before it ends.
  boundary: readonly BorderPiece[]
  // As in a section.
  uncut?: readonly string[]
}

export interface SectionFrame {
  origin: Vec3
  normal: Vec3
  // The bodies left whole where the plane passes through them: a part's body
  // ids, an assembly's instance paths. A path that names no body is ignored.
  uncut?: readonly string[]
  // Where the section stops along its line. Absent when it is complete.
  ends?: SectionEndsFrame
}

export interface SectionEndsFrame {
  // The axis of the view the ends are places on: 0 is x, 1 is y. Model units
  // from the model origin; everything before `start` and past `end` is left out.
  axis: 0 | 1
  start?: number
  end?: number
  // One period of the wavy line that closes an end, Bezier pieces over (along
  // the line, out of it) in millimetres. It repeats from the model origin on.
  wave: readonly BorderPiece[]
}

/** Three-valued anchor resolution (architecture R5). */
export type AnchorStatus = 'resolved' | 'ambiguous' | 'unresolved'

/**
 * One opaque query to resolve, plus the assembly instance path it belongs to.
 * A part source omits `instance`; a part placed twice resolves once per path.
 */
export interface RequestAnchor {
  query: string
  instance?: string
}

/**
 * One stored anchor query answered against the built part. `minted` is the
 * resolved element's current query string in the projection's source table, so
 * Rust can match it by string equality alone (R5: Rust never parses a query).
 * Present only on `resolved`. `instance` scopes the answer when the query is
 * part-local; `message` lets the host name a lost instance.
 */
export interface AnchorResolution {
  query: string
  instance?: string
  status: AnchorStatus
  minted?: string
  message?: string
}

/** One placed body of an assembly source: its handle path and solved pose. */
export interface AssemblyProjectionPart {
  path: string
  // The name a reader knows the instance by, for a note about its body.
  label?: string
  // The part (body id) inside the spec's document this leaf projects.
  partId?: string
  spec: import('../builder').BuildSpec
  transform: import('../../types/cad').Transform3D
}

/** An assembly source: parts already flattened to leaves at world poses. */
export interface AssemblyProjectionSource {
  kind: 'assembly'
  parts: AssemblyProjectionPart[]
}

/**
 * A per-view finding the host shows beside the projection. A note is not a
 * failure: an approximated history still draws correctly to the mesh tolerance,
 * and a seam-only silhouette is named so the view is never silently empty.
 */
export interface ProjectionNote {
  frame: number
  code: 'hidden-approximated' | 'seam-silhouette' | 'lines-dropped' | 'assembly-unsolved' | 'body-not-cut'
  message: string
}

/** One frame that failed while the other frames of the same job projected. */
export interface ProjectionFrameError {
  frame: number
  code: 'projection-failed'
  message: string
}

export interface ProjectViewsResult {
  // One DVP1 byte buffer per requested frame, in request order; null for a
  // frame named in `errors`.
  projections: (Uint8Array | null)[]
  resolutions: AnchorResolution[]
  notes: ProjectionNote[]
  // Per-frame failures. A failure before any frame can be attempted (build
  // failed, no OCC, invalid request) rejects the whole job instead.
  errors: ProjectionFrameError[]
  // HLR time spent, summed over the view runs (not the part build).
  ms: number
}

// ─── HLR segment classes (the helper's `segClass` byte) ───
// A segment may be several of these; a sharp edge has none of the display
// classes, and VISIBLE is clear exactly for a hidden line.
export const HLR_VISIBLE = 1
// Rg1 continuity: a tangent join. A pure tangent (no sewn, no outline bit) is
// the view's tangent-edge option, hidden by default.
export const HLR_SMOOTH = 4
export const HLR_SEWN = 8
export const HLR_OUTLINE = 16
// Never from the helper: the encoder marks the line a cut's border leaves on
// the material. It belongs to a body and to no edge or face of the part.
export const HLR_BREAK = 32

// ─── DVP1 ───

/** The projection wire's magic, version and byte order bump (R12). Version 2
 *  adds the section region table, version 3 the cosmetic thread table; an older
 *  buffer still decodes with the missing tables empty. Version 4 keeps the
 *  layout of 3 and changes what a section says: region loops are in walking
 *  order, and the body table has a row for a body the cut removed. Version 5
 *  ends a thread row with its designation. Version 6 adds the break line, a
 *  segment that names a body, and a region curve without a face. Version 7
 *  adds the uncut bodies' nearest and farthest depth along the view normal.
 *  Version 8 carries the wall radius, an external flag and a tagged mark on a
 *  thread row. Version 9 adds the knurl mark with its pattern and pitch. */
export const DVP_MAGIC = 'DVP1'
export const DVP_VERSION = 9
