
import type { OccHandle } from './occ/handleTable'
import type { KernelPrecision } from './precision'
import type { SheetState } from './sheet/sheetState'

/** History from an OCC boolean operation, classifying output sub-shapes. */
export interface BrepDiff {
  new_faces: unknown[]
  inherited_faces: unknown[]
  new_edges: unknown[]
  inherited_edges: unknown[]
  modified_input_faces: unknown[]
  deleted_input_faces: unknown[]
  modified_input_edges: unknown[]
  deleted_input_edges: unknown[]
}

/** A BrepDiff with every classification list empty. */
export function emptyBrepDiff(): BrepDiff {
  return {
    new_faces: [],
    inherited_faces: [],
    new_edges: [],
    inherited_edges: [],
    modified_input_faces: [],
    deleted_input_faces: [],
    modified_input_edges: [],
    deleted_input_edges: [],
  }
}

/** Canonical indices of the elements a modifier created, valid for `shape` only. */
export interface NewElements {
  shape: OccHandle
  faces: number[]
  edges: number[]
  vertices: number[]
}

/** A 3D solid body tracked through the feature stack. */
export interface PartSolid {
  id: string
  created_by: string
  modified_by: string[]
  // OCC handle (opaque) or null for bodies without geometry.
  shape: OccHandle | null
  sketch_id: string
  brep_diff: BrepDiff | null
  profile_queries: string[]
  /**
   * Construction-by-name identity (query-naming-by-construction). `face_uuids`/
   * `edge_uuids` hold one construction UUID (or null) per face/edge of `shape`,
   * in its canonical sub-shape order (occ/partNames.ts): written by the one
   * place a shape becomes a body (features/partSplit.ts) and read on that same
   * shape, so they change whenever `shape` does. `face_ancestry`/`edge_ancestry`
   * map each UUID to its ancestral fallback tokens.
   */
  face_uuids?: (string | null)[]
  edge_uuids?: (string | null)[]
  face_ancestry?: Record<string, string[]>
  edge_ancestry?: Record<string, string[]>
  /**
   * A cap face's ancestral net (its UUID -> the profile entities that bounded
   * it), kept OUT of `face_ancestry`: that map also feeds edge lineage, and an
   * edge's tokens are the union of its adjacent faces' ancestry, where a cap's
   * whole-loop list would swamp the one profile entity the edge lies on. Only
   * identification reads this map, as the face's ancestral recovery net
   * (occ/prismLineage.ts, join-cap-lineage).
   */
  face_cap_ancestry?: Record<string, string[]>
  /**
   * The elements the body's last modifier created (`brep_diff`'s new faces,
   * edges and their vertices), as canonical indices into `shape`
   * (occ/modifierAttribution.ts). `brep_diff` holds live sub-shapes that die
   * with the build, so a checkpoint restore nulls it; these indices survive,
   * because the restore copy keeps the canonical order.
   */
  brep_new?: NewElements | null
  /**
   * Construction UUID -> the feature that minted that identity, for the face and
   * edge UUIDs whose creator is not the body's `created_by`
   * (occ/modifierAttribution.ts). A UUID names one element for the life of the
   * model, so this survives a later modifier reshaping the body; the
   * last-modifier `brep_new` set alone cannot, which used to move every earlier
   * modifier's elements back onto the body's creator. Absent entries mean the
   * body's creator.
   */
  face_owner?: Record<string, string>
  edge_owner?: Record<string, string>
  /**
   * True when the body's geometry originates from a STEP import (as opposed to
   * native modelling). Imported B-rep carries freeform faces and STEP tolerances
   * that make ShapeUpgrade_UnifySameDomain's face fold spin uncatchably, so
   * booleans against an imported body skip the face merge. Propagated across
   * modifications and cut splits; native tools never set it.
   */
  imported?: boolean
  /**
   * The colour (`#rrggbb`, sRGB) a STEP import read for this body from its
   * file (occ/importColor.ts), absent when the file colours nothing. Derived
   * from the file bytes, carried like `imported`, and surfaced on the body
   * result so the write-back can seed a NEW part_style entry with it.
   */
  import_color?: string
  /**
   * Runtime-only provenance for a body a split minted: the feature whose solve
   * broke it off and the body it was a solid of (features/partSplit.ts). A
   * later split of the body writes its own entry on the new siblings; the entry
   * is never inherited, so it always names the split that produced that body.
   * It is never persisted and never part of a geometry hash; its job is to let a
   * feature ref find the `<source>_N` copies an `operation: add` array split
   * into, which carry the source body's `created_by` rather than the array's
   * (features/boolean.ts arrayMemberIds).
   */
  split_from?: { feature: string; body: string }
  /**
   * The realised precision of the sketch solves this body was built from, the
   * max over its producing sketches' reported misses, floored at the OCC
   * contract (kernel/precision.ts). A boolean or mirror merge reads it so the
   * kernel widens by what the solver measured, within the ceiling; it is not
   * user intent, so it is derived state like `sketch_id`, written by the
   * features that set or merge the body's geometry.
   */
  precision?: KernelPrecision
  /**
   * The sheet a `sheet_metal_start` feature tracks (kernel/sheet/sheetState.ts).
   * Runtime only: never persisted, out of `partVersion`, every geometry hash and
   * the mesh-reuse stamp, like `split_from`. The sheet transaction re-derives
   * it on every build from this body's B-rep and its seed, so suppression and
   * rollback work for free; any sheet entry arms the transaction for a later
   * feature, and an End removes it. Never inherited by a split sibling or a
   * copy (both are refused while tracking).
   */
  sheet?: SheetState
}

/** Cached state at a single feature boundary for partial rebuild. */
export interface FeatureCheckpoint {
  spec: Record<string, unknown>
  result: Record<string, unknown>
  repo_snapshot: Record<string, unknown>
  body_store_snapshot: Record<string, PartSolid>
  /** The render mesh of `body_store_snapshot`, or `{}`. The final checkpoint
   *  always carries one; at most one other (the last pick world) may too. */
  bodies_snapshot: Record<string, unknown>
  /** Final checkpoint only: per body, the feature since whose checkpoint the
   *  body's geometry and naming stayed unchanged through the end of the build
   *  (kernel/builderMeshReuse.ts). The next build reuses a body's mesh when this
   *  feature is still in its clean prefix and the tail left the body alone. */
  mesh_stable_since?: Record<string, string>
}

/** Checkpoint cache passed from one build() call to the next. It is the
 *  solver's private state; the main-thread copy (the `_build_state` stub) is
 *  shared and must never be mutated by consumers. */
export interface BuildState {
  feature_order: string[]
  checkpoints: Record<string, FeatureCheckpoint>
}

/** A right-handed 3D coordinate frame. */
export interface Frame3D {
  origin: [number, number, number]
  x_axis: [number, number, number]
  y_axis: [number, number, number]
  normal: [number, number, number]
}

export function frameFromPlaneTransform(pt: {
  rotation: number[]
  origin: number[]
}): Frame3D {
  const r = pt.rotation
  return {
    origin: [pt.origin[0], pt.origin[1], pt.origin[2]],
    x_axis: [r[0], r[1], r[2]],
    y_axis: [r[3], r[4], r[5]],
    normal: [r[6], r[7], r[8]],
  }
}

export function frameToPlaneTransform(f: Frame3D): {
  rotation: number[]
  origin: number[]
} {
  return {
    rotation: f.x_axis.concat(f.y_axis, f.normal),
    origin: f.origin,
  }
}

/** Compute orthonormal (x_axis, y_axis) for a plane given its unit normal. */
export function normalToFrame(normal: [number, number, number]): {
  x_axis: [number, number, number]
  y_axis: [number, number, number]
} {
  const [nx, ny, nz] = normal
  let ax = 0.0
  let ay = 0.0
  let az = 1.0
  if (Math.abs(nz) >= 0.9) {
    ax = 1.0
    ay = 0.0
    az = 0.0
  }
  let cx = ny * az - nz * ay
  let cy = nz * ax - nx * az
  let cz = nx * ay - ny * ax
  const mag = Math.sqrt(cx * cx + cy * cy + cz * cz)
  if (mag > 1e-12) {
    cx /= mag
    cy /= mag
    cz /= mag
  } else {
    cx = 1.0
    cy = 0.0
    cz = 0.0
  }
  const yx = ny * cz - nz * cy
  const yy = nz * cx - nx * cz
  const yz = nx * cy - ny * cx
  return {
    x_axis: [cx, cy, cz],
    y_axis: [yx, yy, yz],
  }
}

/** Which in-plane axis rule a sketch frame follows. `legacy` is the frozen
 *  pre-world-up rule for a saved sketch stamped `frame_rule: legacy`; new
 *  sketches use the world-up rule. */
export type FrameRule = 'world-up' | 'legacy'

/**
 * The in-plane axes of a sketch frame from its normal under the world-up rule.
 * World is Y-up: local y is world +Y projected onto the plane, and local x is
 * y cross normal, so a vertical plane always reads with Y up on an upright
 * screen. A plane within ~25 degrees of horizontal has no usable up, so it
 * takes the built-in Top convention: +X along world +X, and local y along
 * world -Z for n = +Y (world +Z for n = -Y). The axes are unit, orthogonal and
 * right-handed (x cross y = normal). The legacy rule delegates to the old
 * `normalToFrame`.
 */
export function sketchFrameAxes(
  normal: [number, number, number],
  rule: FrameRule = 'world-up',
): {
  x_axis: [number, number, number]
  y_axis: [number, number, number]
} {
  if (rule === 'legacy') return normalToFrame(normal)
  const len = Math.hypot(normal[0], normal[1], normal[2])
  if (!(len > 1e-12)) return { x_axis: [1, 0, 0], y_axis: [0, 0, 0] }
  const nx = normal[0] / len
  const ny = normal[1] / len
  const nz = normal[2] / len
  // Signed zero is not a distinct axis component; keep the matrices clean.
  const clean = (value: number): number => (Object.is(value, -0) ? 0 : value)
  if (Math.abs(ny) >= 0.9) {
    // No usable world up: project world +X onto the plane and derive y from
    // the right-handed relation so the built-in Top convention is matched.
    let xx = 1 - nx * nx
    let xy = -nx * ny
    let xz = -nx * nz
    const xmag = Math.hypot(xx, xy, xz)
    if (xmag > 1e-12) {
      xx /= xmag
      xy /= xmag
      xz /= xmag
    } else {
      xx = 1
      xy = 0
      xz = 0
    }
    const yx = ny * xz - nz * xy
    const yy = nz * xx - nx * xz
    const yz = nx * xy - ny * xx
    return {
      x_axis: [clean(xx), clean(xy), clean(xz)],
      y_axis: [clean(yx), clean(yy), clean(yz)],
    }
  }
  let yx = -nx * ny
  let yy = 1 - ny * ny
  let yz = -nz * ny
  const ymag = Math.hypot(yx, yy, yz)
  yx /= ymag
  yy /= ymag
  yz /= ymag
  const xx = yy * nz - yz * ny
  const xy = yz * nx - yx * nz
  const xz = yx * ny - yy * nx
  return {
    x_axis: [clean(xx), clean(xy), clean(xz)],
    y_axis: [clean(yx), clean(yy), clean(yz)],
  }
}

/** Local 2D coordinates of a 3D world point on a sketch plane: the in-plane
 *  components of (world - frame.origin) along the frame's x/y axes. A point off
 *  the plane projects to the foot of its perpendicular. Used to express the
 *  document origin (0,0,0) in a sketch's local frame -- only [0,0] when the
 *  plane passes through the global origin (the builtin planes), nonzero for a
 *  sketch on an offset/projected face. */
export function projectWorldToFrame(
  world: readonly [number, number, number],
  frame: Frame3D,
): [number, number] {
  const d: [number, number, number] = [
    world[0] - frame.origin[0],
    world[1] - frame.origin[1],
    world[2] - frame.origin[2],
  ]
  return [
    d[0] * frame.x_axis[0] + d[1] * frame.x_axis[1] + d[2] * frame.x_axis[2],
    d[0] * frame.y_axis[0] + d[1] * frame.y_axis[1] + d[2] * frame.y_axis[2],
  ]
}
