// Construction-by-name identity (query-naming-by-construction).
//
// Every produced face/edge/vertex gets a stable UUID derived from HOW it was
// constructed (feature ids, sketch entity ids, cap roles, parent UUIDs, the
// names around a piece) -- never from where it sits in space. Because the ingredients are
// symbolic and never floats, the UUID recomputes to the same value on every
// rebuild, so a persisted query token still matches after a reload+rebuild.
//
// Siblings that would share a name are told apart by what is around them
// (`siblingKeys`), so one more sibling never moves a name. Geometry survives only
// for siblings with the same surroundings: `placeKeys` tells them by their place in
// a normalized frame, and the name then also says how many there are.

import { sha256Hex } from './sha256'

// Prefixes distinguish the three element kinds inside a token; they are opaque
// to consumers (the resolver keys on the whole string).
export const FACE_UUID_PREFIX = 'u_'
export const EDGE_UUID_PREFIX = 'e_'
export const VERTEX_UUID_PREFIX = 'v_'

// Two split siblings whose relative sort keys fall within this window are a
// near-tie: `orderSplitChildren` refuses to order them (fail-safe over
// fail-wrong) and the caller lets the ancestral path carry recovery.
//
// Dimensionless: every key convention normalizes by its own characteristic
// length first (pieces, edges, vertices, corners and body split by
// the parent AABB span), so the epsilon is one dimensionless
// fraction per convention (1e-3 = 0.1% of that convention's own characteristic
// length), internally consistent and resize-invariant -- never an absolute
// world-unit distance. A uniform parent resize cancels exactly.
export const SPLIT_EPS = 1e-3

function shortHash(s: string): string {
  return sha256Hex(s).slice(0, 16)
}

/** A short name for a symbolic key too long to spell out inside a token. */
export function digestName(key: string): string {
  return shortHash(key)
}

// ─── path grammar (symbolic only, never a float) ───

/** A side face generated from one profile edge: `<createdBy>|side|<entityId>`. */
export function sideFacePath(createdBy: string, sketchEntityId: string): string {
  return `${createdBy}|side|${sketchEntityId}`
}

/**
 * The sorted, deduped profile-entity key of one region (outer loop plus holes),
 * as `<sketchId>/<entityId>` tokens. The cap path is keyed by this, never by the
 * region's position in the loop order: deleting an earlier region must not
 * rename the caps after it. Tokens are symbolic, so the key rebuilds
 * byte-identically.
 */
export function capRegionKey(tokens: string[]): string {
  return [...new Set(tokens)].sort().join('+')
}

/** Which end of its producer a cap closes: the profile side or the far one. */
export type CapSide = 'start' | 'end'

/**
 * A prism/revolve/sweep cap. A feature that makes one cap on a side names it
 * `<createdBy>|cap|<which>` (`regionKey` null): the feature and the side say
 * everything, so no profile edit can rename it. With several caps on the side
 * each adds `|r|<regionKey>`, its region's own profile entities, so a cap keeps
 * its identity when other regions come or go.
 */
export function capFacePath(createdBy: string, which: CapSide, regionKey: string | null): string {
  const side = `${createdBy}|cap|${which}`
  return regionKey === null ? side : `${side}|r|${regionKey}`
}

/** A fillet/chamfer face generated on one edge: `<createdBy>|fillet|<edgeUuid>`. */
export function filletFacePath(createdBy: string, filletedEdgeUuid: string): string {
  return `${createdBy}|fillet|${filletedEdgeUuid}`
}

/** What a shell face is: an offset wall from a kept source face, a rim strip
 *  where a removed face was, an arc blend from an input edge, or an arc corner
 *  from an input vertex. */
export type ShellFaceRole = 'offset' | 'rim' | 'blend' | 'corner'

/**
 * A shell face: `<createdBy>|shell|<role>|<sourceKey>`. The key is construction-
 * based, never geometry: an offset wall uses the face it was offset from, a rim
 * the removed face, a blend an input edge's UUID, and a corner the sorted UUIDs
 * of the edges meeting at its vertex. All survive a thickness change, a face
 * edit or a resize because the source identity does.
 */
export function shellFacePath(createdBy: string, role: ShellFaceRole, sourceKey: string): string {
  return `${createdBy}|shell|${role}|${sourceKey}`
}

/**
 * A face a sheet feature created: `<createdBy>|sheet|<role>|<key>`. The role is
 * the face's job (a bend skin, a flange skin, a rip wall, a relief), and the key
 * is symbolic (a bend id, a flange edge UUID), never a position. A bend centre
 * line has no 3D edge, so its flat curve is named by `bendLinePath` instead.
 */
export type SheetFaceRole =
  | 'bend_inner'
  | 'bend_outer'
  | 'flange_a'
  | 'flange_b'
  | 'flange_side'
  | 'rip_wall'
  | 'relief'

export function sheetFacePath(createdBy: string, role: SheetFaceRole, key: string): string {
  return `${createdBy}|sheet|${role}|${key}`
}

/**
 * A face of the flat B-rep an End leaves behind that carries no folded face
 * identity (a side face the fuse removed, or a split piece of a folded face
 * whose UUID already belongs to another flat face): `<endFeatureId>|sheetend|
 * <rolePath>`. The role path is symbolic and unique per flat face, never a
 * canonical index.
 */
export function sheetEndFacePath(createdBy: string, rolePath: string): string {
  return `${createdBy}|sheetend|${rolePath}`
}

/**
 * A panel face piece split off by a sheet bend: `<parentUuid>|sheetbend|<createdBy>|<side>`.
 * The side name, never a geometric index, keeps the moving piece's identity
 * when the bend line moves or the fixed side flips.
 */
export type SheetSplitSide = 'fixed' | 'moving'

export function sheetSplitFacePath(parentUuid: string, createdBy: string, side: SheetSplitSide): string {
  return `${parentUuid}|sheetbend|${createdBy}|${side}`
}

/** The flat curve of a bend centre line: `<startFeatureId>|bendline|<bendId>`. */
export function bendLinePath(startFeatureId: string, bendId: string): string {
  return `${startFeatureId}|bendline|${bendId}`
}

/** What one face of a hole's cutter is.
 *
 *  A simple hole's cutter is a cylinder: `bore` (lateral), `mouth` (the start
 *  disc, at the plane) and `floor` (the end disc). A through_all cutter starts
 *  backed off outside the body and ends past it, so neither disc survives its
 *  cut; only a blind hole's floor, or a mouth at a site inside the body (where
 *  it roofs the drilled pocket), is a real face of the result.
 *
 *  A counterbore adds a wider `step_wall` from the mouth and the annular
 *  `step_floor` where it meets the bore. A countersink adds the conical `sink`
 *  wall; its cone runs from the mouth down to the bore, so it has no planar
 *  floor of its own. A blind hole with a drill-point tip ends in the conical
 *  `tip` instead of the flat `floor`. */
export type HoleFaceRole = 'bore' | 'floor' | 'mouth' | 'step_wall' | 'step_floor' | 'sink' | 'tip'

/**
 * A face one hole drills at one site: `<createdBy>|hole|<siteSlot>|<role>`,
 * `siteSlot` being the drill site's `<sketchId>/<siteKey>`, where the site key
 * is `<entityId>` for a point entity and `<entityId>:<sub>` for a vertex. A
 * hole cuts its
 * sites one after another, and named off their neighbours its bores were told
 * apart only by the order of those cuts: deleting a site or reordering the
 * points handed a bore the uuid another one had held. The site names the face
 * instead, as the profile entity names a prism's side face.
 */
export function holeFacePath(createdBy: string, siteSlot: string, role: HoleFaceRole): string {
  return `${createdBy}|hole|${siteSlot}|${role}`
}

/** Which side of a split plane a cap closes: the normal side or the other one. */
export type SplitSide = 'above' | 'below'

/**
 * The cap face a split leaves on one body's side of its plane:
 * `<createdBy>|splitcap|<bodySlot>|<side>`. Symbolic only, like
 * `holeFacePath`: the plane offset, the body's size and a `keep` change between
 * one side and both all recompute the same UUID, so a pick on a cap survives the
 * edit. The two sides get distinct names because they are two distinct faces
 * when both are kept. `bodySlot` is the resolved body store key (stable across
 * rebuilds): a split of several bodies mints one cap per body, and without the
 * slot every body's cap on the same side would claim one UUID, which the
 * resolver refuses as a collision by construction.
 */
export function splitPlaneFacePath(createdBy: string, partSlot: string, side: SplitSide): string {
  return `${createdBy}|splitcap|${partSlot}|${side}`
}

/**
 * An imported face, named by the STEP entity id (`#17=ADVANCED_FACE(...)`) the
 * file gave it. Imported geometry has no construction history in THIS system,
 * but it has one in the file, and that id is symbolic: it survives a rebuild and
 * a rescale. `createdBy` keeps two imports of the same file (two `import_step`
 * features) in disjoint UUID namespaces.
 *
 * The entity id alone is NOT unique within a file: a repeated assembly instance
 * (the same part placed twice) shares its TShape, so both copies carry the same
 * `ADVANCED_FACE` entities. `importedInstanceFacePath` adds the per-solid index
 * for exactly that case.
 */
export function importedFacePath(createdBy: string, stepEntityId: number): string {
  return `${createdBy}|step|${stepEntityId}`
}

/**
 * An imported face inside ONE `import_step` feature that produced several
 * solids. The `solidIndex` is the imported-solid STEP identity order
 * (occ/importOrder.ts), the same order `registerPreorderedSplitParts` hands
 * out as `body_x_1`, `body_x_2`, ... A shared STEP entity id (a repeated
 * instance) therefore lands in a disjoint UUID namespace per placement, so the
 * resolver's UUID tier no longer sees a "collision by construction" on every
 * pick. Index 0 is exactly `importedFacePath`, so a single-solid import stays
 * byte-identical to before.
 */
export function importedInstanceFacePath(createdBy: string, stepEntityId: number, solidIndex: number): string {
  const base = importedFacePath(createdBy, stepEntityId)
  return solidIndex > 0 ? `${base}|${solidIndex}` : base
}

/**
 * A face that inherited a tool face's UUID where that UUID is claimed by more
 * than one live face, so the copy needs an identity of its own. Two ways that
 * happens: the boolean KEPT its tool (`keep_tools`), which survives as a body
 * still holding the original, and a cut that reaches several target bodies,
 * which hands one tool's names to each of them. Either way the resolver's UUID
 * tier would refuse every such face with "collision by construction"; scoping
 * the copy under whatever makes it distinct -- the boolean, or the body it
 * landed on -- gives it a stable identity instead, the same move
 * `arrayInstancePath` makes for array copies. The uncontested copy keeps the
 * UUID verbatim, so an ordinary single-target cut names its walls exactly as
 * it always has.
 */
export function toolCopyFacePath(toolFaceUuid: string, scope: string): string {
  return `${toolFaceUuid}|toolcopy|${scope}`
}

/**
 * An instance of a source face produced by an array/transform copy operation.
 * The source face's UUID is the parent; the copy feature id and instance key
 * make the construction path unique across identical transformed copies, so
 * edges on different array instances do not share a query. The key is the
 * instance's own name (`3`, `-1`, `2:-1`), never its position in the generated
 * list: skipping the middle instance must not renumber the copies after it.
 */
export function arrayInstancePath(parentUuid: string, featureId: string, key: string | number): string {
  return `${parentUuid}|array|${featureId}|${key}`
}

/**
 * A copied face of a derived part: the source face's live UUID, the derive
 * feature and the copy location key. The key is an entity id or a pick hash, so
 * deleting one location never renames the others.
 */
export function derivedFacePath(featureId: string, copyKey: string, sourceFaceUuid: string): string {
  return `${featureId}|derive|${copyKey}|${sourceFaceUuid}`
}

// ─── minting ───

/** Mint a face UUID from a symbolic construction path string. */
export function mintFaceUuid(path: string): string {
  return FACE_UUID_PREFIX + shortHash(path)
}

/**
 * One piece of a face that was cut apart, told from its siblings by `key`
 * (`siblingKeys`). The uuid ends in the parent's, so a reader that follows a face
 * through a cut (a tapped bore, a sheet panel) finds its pieces by name
 * (`isPieceOf`). The piece's own hash comes first because ids are spelled from
 * a uuid's leading digits.
 */
export function mintPieceUuid(parentUuid: string, key: string): string {
  return `${mintFaceUuid(`${parentUuid}|piece|${key}`)}${pieceSuffix(parentUuid)}`
}

function pieceSuffix(parentUuid: string): string {
  return `.${parentUuid.slice(FACE_UUID_PREFIX.length)}`
}

/** Whether `uuid` names a piece of some face that was cut apart. */
export function isPieceUuid(uuid: string): boolean {
  return uuid.includes('.')
}

/**
 * The uuid of a copy of the face `sourceUuid`, `pathOf` being the construction
 * path of a copy. The copy of a piece is a piece of the copy, so it stays known as
 * one, and its copied parent finds it.
 */
export function mintCopyUuid(sourceUuid: string, pathOf: (sourceUuid: string) => string): string {
  const copy = mintFaceUuid(pathOf(sourceUuid))
  if (!isPieceUuid(sourceUuid)) return copy
  const parent = FACE_UUID_PREFIX + sourceUuid.slice(sourceUuid.indexOf('.') + 1)
  return copy + pieceSuffix(mintCopyUuid(parent, pathOf))
}

/** The face `uuid` is a piece of, at any depth; a whole face is itself. */
export function wholeFaceUuid(uuid: string): string {
  return isPieceUuid(uuid) ? FACE_UUID_PREFIX + uuid.slice(uuid.lastIndexOf('.') + 1) : uuid
}

/** Whether `uuid` names a piece of the face `ancestorUuid`, or a piece of one. */
export function isPieceOf(uuid: string, ancestorUuid: string): boolean {
  return uuid.endsWith(pieceSuffix(ancestorUuid))
}

/**
 * An edge is the intersection of two faces, so its identity is the (unordered)
 * pair of adjacent face UUIDs. `key` tells it from its siblings when the two
 * faces share several edges (`siblingKeys` over the faces at its ends). A pair's
 * only edge has none, so it never answers for one of several or the other way.
 */
export function deriveEdgeUuid(faceUuidA: string, faceUuidB: string, key: string | null = null): string {
  const [a, b] = [faceUuidA, faceUuidB].sort()
  return EDGE_UUID_PREFIX + shortHash(withEnds(`${a}|${b}`, key))
}

/**
 * A seam edge lies on a single face (e.g. a cylinder's lateral seam), so it has
 * no face pair to derive from. Its identity is that one face's UUID plus a
 * `|seam` role marker, so the path can never collide with a two-face edge path
 * (which is always `uuidA|uuidB` with distinct halves). `key` as for
 * `deriveEdgeUuid`, when one face carries more than one seam edge.
 */
export function deriveSeamEdgeUuid(faceUuid: string, key: string | null = null): string {
  return EDGE_UUID_PREFIX + shortHash(withEnds(`${faceUuid}|seam`, key))
}

function withEnds(base: string, key: string | null): string {
  return key === null ? base : `${base}|ends|${key}`
}

/**
 * A face no producer could name -- typically the corner patch a fillet grows
 * where several blend faces meet, which OCC generates from a VERTEX rather than
 * from any filleted edge. Its identity is the (unordered) set of its named
 * neighbour faces, mirroring `deriveVertexUuid`. The `|corner` marker keeps the
 * path out of the vertex namespace, which uses the bare joined set. `key` tells
 * apart several faces with one neighbour set; `again` counts the faces that took
 * the name in an earlier operation.
 */
export function deriveCornerFaceUuid(neighbourUuids: string[], key: string | null = null, again = 0): string {
  const sorted = [...new Set(neighbourUuids)].sort()
  const base = `${sorted.join('|')}|corner`
  const path = key === null ? base : `${base}|${key}`
  return FACE_UUID_PREFIX + shortHash(again > 0 ? `${path}|again|${again}` : path)
}

/**
 * A vertex is where >=3 faces meet, so its identity is the (unordered) set of
 * adjacent face UUIDs. `key` tells it from its siblings when several vertices
 * have one face set (`siblingKeys` over the edges it bounds).
 */
export function deriveVertexUuid(faceUuids: string[], key: string | null = null): string {
  const base = [...new Set(faceUuids)].sort().join('|')
  return VERTEX_UUID_PREFIX + shortHash(key === null ? base : `${base}|edges|${key}`)
}

// ─── telling siblings apart ───

/**
 * One key per sibling: what `keyOf` says about it by name (the faces around it)
 * when no other sibling says the same. Siblings no name can tell apart are told
 * by their place (`placeKeys`), and the key carries their number, so one of three
 * is never read as one of four. Null for siblings whose places near-tie.
 * `fixedAxes` passes the fixed x/y/z axis order to `placeKeys`.
 */
export function siblingKeys<T>(
  siblings: readonly T[],
  keyOf: (sibling: T) => string,
  positionOf: (sibling: T) => number[],
  fixedAxes = false,
): (string | null)[] {
  const alike = new Map<string, number[]>()  // name -> the siblings it fits
  siblings.forEach((s, i) => {
    const key = keyOf(s)
    const list = alike.get(key)
    if (list === undefined) alike.set(key, [i])
    else list.push(i)
  })
  const out: (string | null)[] = siblings.map(() => null)
  for (const [key, members] of alike) {
    if (members.length === 1) {
      out[members[0]] = key
      continue
    }
    placeKeys(members.map((i) => positionOf(siblings[i])), fixedAxes).forEach((place, k) => {
      if (place !== null) out[members[k]] = `${key}|${members.length}|${place}`
    })
  }
  return out
}

const AXES = 'xyz'
// Two places on an axis are apart when the gap between them is this share of the
// group's extent. Less is what drilling a hole into one of them can move.
const CLEAR_GAP = 0.02
// An axis this close to the widest one is as good: the first of them is used, so
// a square arrangement does not depend on rounding.
const NEARLY_WIDEST = 0.9
// With fixedAxes, an axis whose spread is below this share of the widest is
// noise and is skipped (the 2.5 mm growth can unalign two corners by a whisker
// while the dominant extent still tells them apart).
const FIXED_AXIS_SHARE = 0.25

/**
 * Where each position lies among the others, as `y1/2`: the second of two places
 * along y. Normally the axis they are furthest apart on decides, never one on
 * which they only differ by noise; positions that share a place there are told
 * by the next (`y1/2.x0/3`). With `fixedAxes`, the axes are tried in the fixed
 * order x, y, z and the first that separates places decides, so faces alike by
 * every name keep their keys when growth crosses the near-widest tie threshold
 * the default rule switches axes at (the four box walls of seed 672). The axis
 * is part of the key, so when another one takes over the old keys are gone
 * instead of meaning another sibling. Null where nothing separates two
 * positions clearly.
 */
function placeKeys(positions: readonly number[][], fixedAxes = false): (string | null)[] {
  const out: (string | null)[] = positions.map(() => null)
  if (positions.some((p) => p.some((x) => Number.isNaN(x)))) return out
  const dims = Math.max(...positions.map((p) => p.length))
  const at = (i: number, axis: number): number => positions[i][axis] ?? 0
  const extents = (members: readonly number[]): number[] => Array.from({ length: dims }, (_, axis) => {
    const values = members.map((i) => at(i, axis))
    return Math.max(...values) - Math.min(...values)
  })
  const everyone = positions.map((_, i) => i)
  const clear = Math.max(SPLIT_EPS, CLEAR_GAP * Math.max(...extents(everyone)))
  const split = (members: readonly number[], axis: number): number[][] => {
    const sorted = [...members].sort((a, b) => at(a, axis) - at(b, axis))
    const places: number[][] = []
    sorted.forEach((i, k) => {
      if (k > 0 && at(i, axis) - at(sorted[k - 1], axis) < clear) places[places.length - 1].push(i)
      else places.push([i])
    })
    return places
  }
  const place = (members: readonly number[], outer: string): void => {
    if (members.length < 2) return
    const extent = extents(members)
    if (!fixedAxes) {
      const axis = extent.findIndex((e) => e >= NEARLY_WIDEST * Math.max(...extent))
      const places = split(members, axis)
      if (places.length === 1) return
      places.forEach((here, rank) => {
        const key = `${outer}${AXES[axis] ?? axis}${rank}/${places.length}`
        if (here.length === 1) out[here[0]] = key
        else place(here, `${key}.`)
      })
      return
    }
    const widest = Math.max(...extent)
    for (let axis = 0; axis < dims; axis++) {
      if (extent[axis] < FIXED_AXIS_SHARE * widest) continue
      const places = split(members, axis)
      if (places.length === 1) continue
      places.forEach((here, rank) => {
        const key = `${outer}${AXES[axis] ?? axis}${rank}/${places.length}`
        if (here.length === 1) out[here[0]] = key
        else place(here, `${key}.`)
      })
      return
    }
  }
  place(everyone, '')
  return out
}

// ─── split-sibling ordering (the confined geometry) ───

/** A split child paired with its sort key in the parent's normalized frame. */
export interface SplitChild<T> {
  item: T
  // Sort key: `[u, v]` in the parent face's [0,1]^2 frame, or `[t]` along a
  // parent edge, or a topological side index. All components are relative +
  // normalized so a uniform parent resize cancels.
  key: number[]
}

function keyLess(a: number[], b: number[]): number {
  const n = Math.max(a.length, b.length)
  for (let i = 0; i < n; i++) {
    const av = a[i] ?? 0
    const bv = b[i] ?? 0
    if (av < bv) return -1
    if (av > bv) return 1
  }
  return 0
}

function keyDistance(a: number[], b: number[]): number {
  const n = Math.max(a.length, b.length)
  let maxd = 0
  for (let i = 0; i < n; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0))
    if (d > maxd) maxd = d
  }
  return maxd
}

/**
 * Deterministically order split siblings by their relative position in the
 * parent's own frame, returning the items sorted stably. Returns `null` (a
 * refusal) when any two siblings sort within `SPLIT_EPS`: an ambiguous order
 * must not silently pick wrong, so the caller assigns no split UUID and lets
 * the ancestral path recover.
 */
export function orderSplitChildren<T>(children: SplitChild<T>[]): T[] | null {
  if (children.length === 0) return []
  // A NaN component is a geometry-read failure. NaN sorts as equal in keyLess and
  // keyDistance ignores it (NaN > maxd is false), so without this gate a broken key
  // silently lands on stable-sort insertion order -- OCC explorer order by another
  // name. Refuse the whole group instead.
  for (const c of children) {
    if (c.key.some((k) => Number.isNaN(k))) return null
  }
  const sorted = [...children].sort((x, y) => keyLess(x.key, y.key))
  // Check every pair, not just adjacent ones: keyDistance nearness is a max
  // over components while keyLess sorts lexicographically, so a near-tied pair
  // can sit non-adjacent with a third key interleaving between them. That
  // escape left an ambiguous order silently assigned. O(n^2) is fine for the
  // small sibling counts that reach here.
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      if (keyDistance(sorted[i].key, sorted[j].key) < SPLIT_EPS) return null
    }
  }
  return sorted.map((c) => c.item)
}
