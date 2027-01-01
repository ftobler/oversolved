// Decorate the structural topology emitted by the Rust/WASM area builder
// (`detect_topology_bytes`) with the ancestry query strings and line-division
// classifiers that stay on the TypeScript side of the split. Rust owns the
// geometry; `query.ts` and the classifiers stay here because 21 other modules
// depend on the exact query strings byte-for-byte.
//
// The Rust output carries two decoration hints this module consumes and strips:
//   - per edge:    `edge_type` ("straightedge" | "edge")
//   - per surface: `face_entity_ids` (source entity ids, pre-emitWire/pre-sort)
// Everything else (geometry, vertex ids, indices) is already final.

import { makeAncestryQuery, emitWire, absolute, parseAncestry } from "./query"
import { loopInteriorPoint, CENTROID_ARC_SAMPLES } from "./profileLoops"
import { validateSketchArea } from "./profileDiagnostics"
import type { TopologyBytes } from "@/wasm-kernel/wasmTypes"

const EPS = 1e-9

type Pt = number[]
type Geom = Record<string, unknown>

/** The decorated area-builder output. */
export interface TopologyDict {
  intersection_points: Record<string, { x: number; y: number }>
  vertices: Record<string, { x: number; y: number }>
  edges: Record<string, unknown>[]
  surfaces: Record<string, unknown>[]
  /** Declared contacts the realised geometry did not meet, carried only when
   *  there is at least one so the frozen parity fixtures stay key-exact. */
  unmet_contacts?: UnmetContact[]
  /** Places where a closed outline still lost its area, carried only when
   *  there is at least one so the frozen parity fixtures stay key-exact. */
  unclear_areas?: UnclearArea[]
}

/** A declared contact the builder refused to weld: its realised gap exceeded
 *  the sketch's verdict width. `a`/`b` are the two authored points. */
export interface UnmetContact {
  id: string
  a: number[]
  b: number[]
  gap: number
}

/** Curves that run too close together to tell which area lies between them,
 *  so the face there was not published. `entities` are source entity ids. */
export interface UnclearArea {
  entities: string[]
  at: number[]
}

/** One declared contact on the wire, as `declaredContacts` lowers it. */
export interface WireContact {
  id: string
  kind: 'join' | 'on' | 'tangent'
  a: { entity: string; point?: string }
  b: { entity: string; point?: string }
  join?: boolean
}

// Bytes-in/bytes-out shape of the Rust `detect_topology_bytes` entry point. The
// canonical declaration is the neutral wasmTypes module; re-exported here so
// kernel/features/sketch.ts keeps its import site.
export type { TopologyBytes } from "@/wasm-kernel/wasmTypes"

/** The structural JSON the Rust kernel returns (no query strings yet). */
interface StructuralTopology {
  intersection_points: Record<string, { x: number; y: number }>
  vertices: Record<string, { x: number; y: number }>
  edges: Record<string, unknown>[]
  surfaces: Record<string, unknown>[]
  unmet_contacts?: UnmetContact[]
  unclear_areas?: UnclearArea[]
}

// ─── line-division classifiers (TS-side) ───

/** Side tokens for every line edge, or `null` when the loop has no verified
 *  interior point to test against. `null` is distinct from `[]` (no line
 *  edges): a surface that cannot be probed must make its whole group skip
 *  rather than leave a group-mate separated alone. */
function lineSideTokens(surface: Record<string, unknown>): string[] | null {
  const boundary = (surface["boundary"] as Record<string, unknown>[]) ?? []
  if (boundary.length === 0) return []
  const probe = loopInteriorPoint(boundary, CENTROID_ARC_SAMPLES)
  if (!probe) return null
  const cx = probe[0]
  const cy = probe[1]
  const tokens = new Set<string>()
  for (const e of boundary) {
    if (e["kind"] !== "line") continue
    const eid = e["id"] as string | null | undefined
    const s = e["start"] as Pt | undefined
    const en = e["end"] as Pt | undefined
    if (!eid || !s || !en) continue
    const ends: [number, number][] = [
      [s[0], s[1]],
      [en[0], en[1]],
    ].sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1])) as [number, number][]
    const [x1, y1] = ends[0]
    const [x2, y2] = ends[1]
    const cross = (x2 - x1) * (cy - y1) - (y2 - y1) * (cx - x1)
    if (Math.abs(cross) < EPS) continue
    tokens.add("cls_ld_" + eid + (cross > 0 ? "_p" : "_n"))
  }
  return [...tokens].sort()
}

function attachLineDivisionClassifiers(surfaces: Record<string, unknown>[]): void {
  const groups = new Map<string, Record<string, unknown>[]>()
  for (const s of surfaces) {
    const q = (s["query"] as string) ?? ""
    if (!q.startsWith("?")) continue
    const [ids] = parseAncestry(q)
    const keyIds = ids.filter((i) => i.startsWith("@") && i.includes("/"))
    const key = [...new Set(keyIds)].sort().join(" ")
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(s)
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const groupTokens = group.map((s) => lineSideTokens(s))
    // One unprobed member invalidates the whole group: attaching tokens to the
    // others would separate them asymmetrically and later strand a bare pick.
    if (groupTokens.some((tokens) => tokens === null)) continue
    for (let i = 0; i < group.length; i++) {
      const s = group[i]
      const tokens = groupTokens[i] as string[]
      if (!tokens.length) continue
      s["classifiers"] = tokens
      const [ids, t] = parseAncestry(s["query"] as string)
      s["query"] = makeAncestryQuery([...ids, ...tokens.map((tok) => "@" + tok)], t)
    }
  }
}

// ─── decoration ───

/**
 * Attach ancestry query strings + classifiers to the Rust structural topology,
 * producing the same `TopologyDict` the TS `detectTopology` returns.
 */
export function decorateTopology(structural: StructuralTopology, featureId: string): TopologyDict {
  const edges = structural.edges.map((e) => {
    const edgeType = (e["edge_type"] as string) ?? "edge"
    const entityId = e["entity_id"] as string
    const edgeIndex = e["edge_index"] as number
    const ancestorIds = [emitWire(absolute(featureId, entityId)), `edge:${edgeIndex}`, emitWire(absolute(featureId))]
    const query = makeAncestryQuery(ancestorIds, edgeType)
    const out: Geom = { query }
    for (const [k, v] of Object.entries(e)) {
      if (k === "edge_type") continue  // decoration hint, not part of the dict
      out[k] = v
    }
    return out
  })

  const surfaces = structural.surfaces.map((s, idx) => {
    const faceEntityIds = (s["face_entity_ids"] as string[]) ?? []
    const absIds = faceEntityIds.map((eid) => emitWire(absolute(featureId, eid))).sort()
    const ids = [...absIds, `surface:${idx}`, emitWire(absolute(featureId))]
    const query = makeAncestryQuery(ids, "flatface")
    const out: Geom = {}
    for (const [k, v] of Object.entries(s)) {
      if (k === "face_entity_ids") continue  // decoration hint, stripped
      out[k] = v
    }
    out["query"] = query
    return out
  })

  // Line-side classifiers run after the base queries.
  attachLineDivisionClassifiers(surfaces)

  return {
    intersection_points: structural.intersection_points,
    vertices: structural.vertices,
    edges,
    surfaces,
  }
}

// ─── area-region classifiers ───

/** Boundary curve tokens (`@<sketch>/<entity>`) of a surface query, sorted,
 *  multiplicity preserved: one entity can supply two arcs of one boundary. */
function surfaceCurveTokens(surface: Geom): string[] {
  const q = (surface["query"] as string) ?? ""
  if (!q.startsWith("?")) return []
  try {
    const [ids] = parseAncestry(q)
    return ids.filter((id) => id.startsWith("@") && id.includes("/")).sort()
  } catch {
    return []
  }
}

function surfaceClassifierTokens(surface: Geom): string[] {
  const q = (surface["query"] as string) ?? ""
  if (!q.startsWith("?")) return []
  try {
    const [ids] = parseAncestry(q)
    return ids.filter((id) => id.startsWith("@cls_")).map((id) => id.slice(1)).sort()
  } catch {
    return []
  }
}

/**
 * Which side of each boundary arc/circle/ellipse the region sits on: inside
 * (`in`) or outside (`out`) its supporting conic, read at a verified interior
 * point of the region's own loop (a concave area's centroid can sit in its
 * notch or bore and invert the answer). Together with the line-side
 * classifiers this names areas that share their boundary curves (crossing
 * circles), by what differs between them, independently of their order or the
 * `surface:N` rank. Returns `null` when no interior point verifies, so the
 * caller skips the whole group.
 */
function areaMembershipTokens(surface: Geom): string[] | null {
  const boundary = (surface["boundary"] as Geom[]) ?? []
  if (boundary.length === 0) return []
  const probe = loopInteriorPoint(boundary, CENTROID_ARC_SAMPLES)
  if (!probe) return null
  const tokens = new Set<string>()
  for (const e of boundary) {
    const id = e["id"] as string | null | undefined
    if (!id) continue
    const kind = e["kind"]
    const center = e["center"]
    if (!Array.isArray(center)) continue
    const dx = probe[0] - Number(center[0])
    const dy = probe[1] - Number(center[1])
    if (kind === "arc" && typeof e["radius"] === "number") {
      const r = e["radius"] as number
      tokens.add(`cls_ar_${id}_${dx * dx + dy * dy <= r * r ? "in" : "out"}`)
    } else if ((kind === "ellipse" || kind === "ellipse_arc")
      && typeof e["a"] === "number" && typeof e["b"] === "number") {
      const a = e["a"] as number
      const b = e["b"] as number
      if (!(a > 0) || !(b > 0)) continue
      const theta = (Number(e["theta"] ?? 0) * Math.PI) / 180
      const cs = Math.cos(theta)
      const sn = Math.sin(theta)
      const u = dx * cs + dy * sn
      const v = -dx * sn + dy * cs
      tokens.add(`cls_ar_${id}_${(u * u) / (a * a) + (v * v) / (b * b) <= 1 ? "in" : "out"}`)
    }
  }
  return [...tokens].sort()
}

function attachAreaMembershipClassifiers(surfaces: Geom[]): void {
  const groups = new Map<string, Geom[]>()
  for (const s of surfaces) {
    const curves = surfaceCurveTokens(s)
    if (curves.length === 0) continue
    const key = [...curves, ...surfaceClassifierTokens(s)].join(" ")
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(s)
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const groupTokens = group.map((s) => areaMembershipTokens(s))
    // A `[]` token list would count as a distinct token set and let the probed
    // group-mate mint alone; an unprobed member must skip the whole group.
    if (groupTokens.some((tokens) => tokens === null)) continue
    const tokens = groupTokens as string[][]
    if (new Set(tokens.map((t) => t.join(" "))).size < 2) continue
    for (let i = 0; i < group.length; i++) {
      const s = group[i]
      const existing = surfaceClassifierTokens(s)
      const added = tokens[i].filter((tok) => !existing.includes(tok))
      if (added.length === 0) continue
      const q = s["query"] as string
      const [ids, t] = parseAncestry(q)
      s["query"] = makeAncestryQuery([...ids, ...added.map((tok) => "@" + tok)], t)
      s["classifiers"] = [...existing, ...added].sort()
    }
  }
}

/**
 * Stamp each surface with whether it can actually become a profile, before
 * anything advertises it. The viewport fills every surface and the picker offers
 * every surface, so an area the loop chainer will drop reads to the user as
 * extrudable right up to the moment the feature goes red.
 *
 * Kept OUT of `decorateTopology` on purpose: that function is pinned
 * byte-for-byte against the frozen Python-parity golden (occ/__fixtures__/
 * topology.json, key-exact), so a new TS-side decoration key belongs in its own
 * pass on the way to the feature result. Cheap and conservative -- it runs in
 * the solver worker where OCC is not loaded, so `buildable: true` means "nothing
 * here is provably wrong", never "the kernel will accept it".
 *
 * Pure: returns a new dict, surfaces copied.
 */
export function stampAreaBuildability(topology: TopologyDict): TopologyDict {
  const surfaces = topology.surfaces.map((s) => {
    const validation = validateSketchArea(s)
    const out: Geom = { ...s, buildable: validation.buildable }
    // Both are stamped: the prose is what a human reads in the feature error,
    // the code is what survives being persisted in `_topo_<fid>` and reworded
    // prose later.
    if (validation.reason !== undefined) out["reason"] = validation.reason
    if (validation.reasonCode !== undefined) out["reason_code"] = validation.reasonCode
    return out
  })
  attachAreaMembershipClassifiers(surfaces)
  return { ...topology, surfaces }
}

/**
 * Identity unification for lazy inferred materialization. The area
 * builder classifies only curves -- point entities are dropped (`classify` in
 * `dcel.rs`) -- so it rederives a curve-curve crossing every solve with no idea a
 * real `point` now owns that contact. Once a point is materialized there, the
 * topology must lean on that point's identity instead of re-emitting an ephemeral
 * positional intersection vertex. This drops every `intersection_points` entry
 * that coincides with a materialized point, so all downstream consumers (snap/pick
 * markers, the topology-vertex registration in `postRegister`, the SVG overlay)
 * resolve the contact through the stable point entity, not a transient `_vN`.
 *
 * Pure; the inferred crossing simply yields to the real point. Edges/surfaces are
 * untouched -- they are already built in Rust; `intersection_points` is only the
 * rendered/snappable vertex list.
 */
export function reconcileMaterializedContacts(
  topology: TopologyDict,
  pointPositions: ReadonlyArray<readonly [number, number]>,
  tol = 1e-3,
): TopologyDict {
  if (pointPositions.length === 0) return topology
  const kept: Record<string, { x: number; y: number }> = {}
  for (const [vid, pt] of Object.entries(topology.intersection_points)) {
    const owned = pointPositions.some(p => Math.hypot(p[0] - pt.x, p[1] - pt.y) < tol)
    if (!owned) kept[vid] = pt
  }
  return { ...topology, intersection_points: kept }
}

/**
 * Serialize richGeom as the ordered `[[eid, geom], ...]` payload Rust expects.
 *
 * Contacts ride beside the entity array in an object form. The bare array stays
 * the encoding when there are none, so every pre-contact caller (and every
 * frozen fixture) keeps its exact bytes.
 */
function encodeTopologyInput(
  richGeom: Record<string, Record<string, unknown>>,
  contacts: WireContact[],
): Uint8Array {
  const entries = Object.entries(richGeom)
  const payload = contacts.length === 0 ? entries : { entities: entries, contacts }
  return new TextEncoder().encode(JSON.stringify(payload))
}

/**
 * Run the Rust area builder over `richGeom` (plus the author's declared
 * contacts) and decorate the result. The area builder lives entirely in
 * Rust/WASM now; `topologyBytes` must be wired (browser via
 * `initSketchSolver`, node harness via `setSketchTopology`). It is only null
 * on a fresh checkout with no `just wasm` build, where `solveSketch` already
 * throws on the missing solver before reaching here.
 */
export function solveTopology(
  richGeom: Record<string, Record<string, unknown>>,
  featureId: string,
  topologyBytes: TopologyBytes | null,
  contacts: WireContact[] = [],
): TopologyDict {
  if (!topologyBytes) {
    throw new Error("topology: Rust area builder not initialised (run `just wasm`)")
  }
  const outBytes = topologyBytes(encodeTopologyInput(richGeom, contacts))
  const structural = JSON.parse(new TextDecoder().decode(outBytes)) as StructuralTopology
  const decorated = decorateTopology(structural, featureId)
  // Conditional so the frozen Python-parity fixtures (key-exact) are unchanged
  // for an ordinary sketch with no unmet declared contact or lost area.
  const unmet = structural.unmet_contacts ?? []
  const unclear = structural.unclear_areas ?? []
  let out = decorated
  if (unmet.length) out = { ...out, unmet_contacts: unmet }
  if (unclear.length) out = { ...out, unclear_areas: unclear }
  return out
}
