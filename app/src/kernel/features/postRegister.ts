/**
 * After a feature solves, register its solved state into the repo so downstream features can
 * resolve it.
 *
 * Two halves run here: 1. Profile extraction (the MVP slice, commit `5598813`): plane
 * (`_pt_<id>`) and topology (`_topo_<id>`) so extrude/revolve/hole can build the profile. 2.
 * Query resolution (this shard): solved-entity slash registration (`@feature/entity/...`) plus
 * topology surface/edge/vertex ancestry, so picks/dimensions resolve into solved sketch
 * geometry. The hole leaf reads a point's `<sketch>/<eid>/xy` element straight out of (1)'s
 * slash registry.
 *
 * Deferred follow-on: area re-id (`match_area_reid` + `_apply_area_reid`), which keeps area
 * picks edit-stable across topology-changing edits (line -> arc). The full-doc regression test
 * always rebuilds from scratch, so prev surfaces are empty and re-id never fires there; it only
 * matters in the live incremental path.
 */

import type { Repository } from '../query'
import {
  canonical,
  evictAncestryAndRegister,
  parseAncestry,
  ref,
  isClassifierId,
} from '../query'
import { frameFromPlaneTransform, sketchFrameAxes, type FrameRule } from '../types3d'
import { loopCentroid, type LoopEdge } from '../profileLoops'
import { BUILTIN_PLANES } from '../solverConstants'
import { sketchToWorld2d, type PlaneLike } from './shared/planes'
import { precisionKey, precisionOfSolve } from '../precision'
import { stripRefSigil } from '@/utils/refSigil'
import { featureDisplayName, sketchDisplayName, featureRows } from '@/utils/core/displayNames'
import { pickKindWord, pickName } from '@/utils/query/pickName'
import { entityPointKeys, entityPointXY } from '@/registry'
import { resolveLegacyCapQuery } from './shared/legacyCapHandoff'

type Dict = Record<string, unknown>

const BARE_PLANE: Record<string, string> = {
  Top: 'builtin_plane_top',
  Front: 'builtin_plane_front',
  Right: 'builtin_plane_right',
}

function planeLikeOf(plane: Dict): PlaneLike {
  return {
    origin: plane.origin as number[],
    x_axis: plane.x_axis as number[],
    y_axis: plane.y_axis as number[],
    normal: plane.normal as number[],
  }
}

function isFaceRecord(plane: Dict): boolean {
  return typeof plane.type === 'string' && plane.type.endsWith('face')
}

function isPartFaceRecord(plane: Dict): boolean {
  return 'body_id' in plane || 'face_index' in plane || 'uuid' in plane
}

/** A resolved face payload as a sketch frame. Under the world-up rule the
 *  in-plane axes come from the face normal, never from the stored payload axes
 *  (which a body face registers for other readers). Under `legacy` the old
 *  axes come back: the normal rule for a body face, or the stored axes of a
 *  sketch surface or top face for the rest. */
function faceFrameOf(plane: Dict, rule: FrameRule): PlaneLike {
  const normal = plane.normal as [number, number, number]
  const origin = plane.origin as number[]
  if (rule === 'world-up') {
    const axes = sketchFrameAxes(normal, rule)
    return { origin, x_axis: axes.x_axis, y_axis: axes.y_axis, normal }
  }
  if (isPartFaceRecord(plane)) {
    const axes = sketchFrameAxes(normal, rule)
    return { origin, x_axis: axes.x_axis, y_axis: axes.y_axis, normal }
  }
  let xAxis = plane.x_axis as number[] | undefined
  let yAxis = plane.y_axis as number[] | undefined
  if (xAxis === undefined || yAxis === undefined) {
    const derived = sketchFrameAxes(normal, rule)
    xAxis ??= derived.x_axis
    yAxis ??= derived.y_axis
  }
  return { origin, x_axis: xAxis, y_axis: yAxis, normal }
}

function planeFrameOf(plane: Dict, rule: FrameRule = 'world-up'): PlaneLike {
  if (isFaceRecord(plane)) return faceFrameOf(plane, rule)
  let xAxis = plane.x_axis as number[] | undefined
  let yAxis = plane.y_axis as number[] | undefined
  if (xAxis === undefined || yAxis === undefined) {
    const derived = sketchFrameAxes(plane.normal as [number, number, number], rule)
    xAxis ??= derived.x_axis
    yAxis ??= derived.y_axis
  }
  return { origin: plane.origin as number[], x_axis: xAxis, y_axis: yAxis, normal: plane.normal as number[] }
}

function isPlaneLike(v: unknown): v is PlaneLike & Dict {
  return !!v && typeof v === 'object' && 'normal' in (v as Dict) && 'origin' in (v as Dict)
}

function isDict(v: unknown): v is Dict {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/**
 * What the resolver knows about the calling sketch, so an unresolved plane can
 * name the cause instead of guessing: a plane defined later in the log is a
 * reorder away, while a missing id is an authoring mistake. Optional because
 * the unit tests resolve against a bare repository.
 */
export interface SketchPlaneContext {
  sketchId?: string
  featuresById?: Record<string, Dict>
  // The calling sketch's frame rule; absent means the current world-up rule.
  frameRule?: FrameRule
}

function unresolvedPlaneError(bare: string, context: SketchPlaneContext): Error {
  const features = context.featuresById
  const planeFeature = features?.[bare]
  if (planeFeature !== undefined && planeFeature.kind === 'plane') {
    const rows = featureRows(features ?? {})
    const order = Object.keys(features ?? {})
    const planeAt = order.indexOf(bare)
    const sketchAt = context.sketchId === undefined ? -1 : order.indexOf(context.sketchId)
    if (sketchAt >= 0 && planeAt > sketchAt) {
      // Name the one-step fix: the anchor form needs no row counting
      // (Extruder_Support F4 counted seventeen rows by hand). The tree renders
      // the same label-or-ordinal name, and the command is named without ids.
      return new Error(
        `${featureDisplayName(planeFeature, rows)} is defined after ` +
          `${sketchDisplayName(context.sketchId ?? '', rows)}; ` +
          'move it up with `reorder_features` (before this row)',
      )
    }
    return new Error(
      `${featureDisplayName(planeFeature, rows)} comes before this sketch but reported no frame `
      + '(is it suppressed or failed?)',
    )
  }
  const bareRow = features?.[bare]
  if (bareRow !== undefined) {
    return new Error(
      `${featureDisplayName(bareRow, featureRows(features ?? {}))} is not a plane; `
      + 'use a builtin plane, a plane feature, or a face query',
    )
  }
  return new Error(
    'a plane pick did not resolve; use a builtin plane, a plane feature defined before this sketch, or a face query',
  )
}

/**
 * The name of the plane pick in a refusal: `the plane pick, Edge of sketch 4,`
 * or just `the plane pick` when the query names no feature this document knows.
 * The label is the chip's own (`pickName`), so the sentence and the chip agree.
 */
function planePickSubject(planeQuery: string, context: SketchPlaneContext): string {
  const name = pickName(planeQuery, { featuresById: context.featuresById })
  return name === null ? 'the plane pick' : `the plane pick, ${name},`
}

/** Whether a thrown reason is itself a raw query. Such a reason would put the
 *  ancestry string back in front of the user, so it stays out of the sentence. */
function isRawQueryText(text: string): boolean {
  return /[?@;]/.test(text)
}

/** A `?` plane pick that no longer resolves, named and with the one-step fix. */
function unresolvedPlanePickError(
  planeQuery: string,
  context: SketchPlaneContext,
  reason?: string,
): Error {
  const noun = pickKindWord(planeQuery)
  const detail = reason !== undefined && !isRawQueryText(reason) ? ` (${reason})` : ''
  return new Error(
    `${planePickSubject(planeQuery, context)} no longer resolves; the ${noun} it named is gone. `
    + `Pick the plane again${detail}`,
  )
}

/** A `?` plane pick that resolved to something that carries no plane frame. */
function nonPlanePickError(
  planeQuery: string,
  resolved: unknown,
  context: SketchPlaneContext,
): Error {
  const type = isDict(resolved) && typeof resolved.type === 'string' ? resolved.type : ''
  let phrase: string | null = null
  if (type === 'straightedge' || type === 'edge') phrase = 'an edge'
  else if (type === 'vertex' || type === 'point') phrase = 'a vertex'
  else if (type.endsWith('face') && type !== 'flatface') phrase = 'a curved face'
  else if (type === '') {
    const kind = pickKindWord(planeQuery)
    if (kind === 'edge') phrase = 'an edge'
    else if (kind === 'vertex') phrase = 'a vertex'
  }
  const subject = planePickSubject(planeQuery, context)
  return new Error(
    phrase === null
      ? `${subject} is not a plane or a flat face; pick a plane or a flat face`
      : `${subject} is ${phrase}, not a plane or a flat face; pick a plane or a flat face`,
  )
}

/**
 * Resolve a sketch's plane query to a plane frame. Handles builtin planes
 * (`builtin_plane_*`, bare `Front`/`Top`/`Right`), plane features already
 * registered as `_pt_<id>`, and ancestry queries (`?...:flatface`) resolved
 * through the repository (face elements carry `origin`/`normal`/`x_axis`/`y_axis`).
 *
 * A query that does not resolve is refused: silently drawing the sketch on
 * Front moved geometry the author never placed there (a plane feature later in
 * the log, or a face that an upstream edit stopped resolving). An absent or
 * empty query is refused too; there is no world frame default.
 */
export function resolveSketchPlane(
  planeQuery: string | null | undefined,
  globalRepo: Repository,
  context: SketchPlaneContext = {},
): PlaneLike {
  if (!planeQuery || planeQuery.trim() === '') {
    throw new Error('a sketch has no plane; pick a plane to place it')
  }

  // Ancestry queries mirror Python's resolve_ref calling globalRepo.query().
  if (planeQuery.startsWith('?')) {
    let resolved: unknown
    try {
      resolved = resolveLegacyCapQuery(globalRepo, planeQuery) ?? globalRepo.query(planeQuery, null)
    } catch (e) {
      throw unresolvedPlanePickError(
        planeQuery, context, e instanceof Error ? e.message : String(e),
      )
    }
    if (resolved && isDict(resolved) && isPlaneLike(resolved)) {
      return planeFrameOf(resolved, context.frameRule ?? 'world-up')
    }
    if (resolved === null || resolved === undefined) throw unresolvedPlanePickError(planeQuery, context)
    throw nonPlanePickError(planeQuery, resolved, context)
  }

  const bare = stripRefSigil(planeQuery, '@$')
  if (BUILTIN_PLANES[bare]) return planeLikeOf(BUILTIN_PLANES[bare])
  if (BARE_PLANE[planeQuery]) return planeLikeOf(BUILTIN_PLANES[BARE_PLANE[planeQuery]])
  if (BARE_PLANE[bare]) return planeLikeOf(BUILTIN_PLANES[BARE_PLANE[bare]])
  const reg = globalRepo.elements.get('_pt_' + bare) ?? globalRepo.elements.get(bare)
  if (isPlaneLike(reg)) {
    const record = reg
    if (isFaceRecord(record)) return faceFrameOf(record, context.frameRule ?? 'world-up')
    if ((context.frameRule ?? 'world-up') === 'legacy') {
      const legacy = record.legacy_frame
      if (isDict(legacy) && isPlaneLike(legacy)) return planeLikeOf(legacy)
    } else {
      const up = record.world_up_frame
      if (isDict(up) && isPlaneLike(up)) return planeLikeOf(up)
    }
    return planeLikeOf(record)
  }
  throw unresolvedPlaneError(bare, context)
}

/** Rich geometry for one solved entity. `flags` is the entity record's per-kind
 *  bits (`fit_spline` handles); ignored by every other kind. */
export function enrichSketchEntity(kind: string, ep: number[], flags = 0): Dict {
  const rad = (deg: number): number => (deg * Math.PI) / 180
  if (kind === 'line') return { start: [ep[0], ep[1]], end: [ep[2], ep[3]] }
  if (kind === 'circle') return { center: [ep[0], ep[1]], radius: ep[2] }
  if (kind === 'arc') {
    const [cx, cy, r, a0, a1] = ep
    return {
      center: [cx, cy],
      radius: r,
      angle_start: a0,
      angle_end: a1,
      start: [cx + r * Math.cos(rad(a0)), cy + r * Math.sin(rad(a0))],
      end: [cx + r * Math.cos(rad(a1)), cy + r * Math.sin(rad(a1))],
    }
  }
  if (kind === 'ellipse') {
    // Full closed ellipse (partial elliptical arcs are lowered to splines).
    // `kind` is carried so topology classifies it unambiguously: it has a
    // center like a circle but is not one.
    const [cx, cy, a, b, theta] = ep
    return { kind: 'ellipse', center: [cx, cy], a, b, theta }
  }
  if (kind === 'spline') {
    // Cubic Bezier: P1/P4 on-curve endpoints, P2/P3 control handles. `kind`
    // disambiguates it from a line (both carry start/end and no radius).
    const [x1, y1, x2, y2, x3, y3, x4, y4] = ep
    return { kind: 'spline', start: [x1, y1], end: [x4, y4], c1: [x2, y2], c2: [x3, y3] }
  }
  if (kind === 'fit_spline') {
    // Fit points then the optional handles as absolute points (D2). The wire
    // flags say which handles are present; the area builder rebuilds the chain.
    const handleCount = (flags & 1 ? 1 : 0) + (flags & 2 ? 1 : 0)
    const n = (ep.length - 2 * handleCount) / 2
    const points: [number, number][] = []
    for (let i = 0; i < n; i++) points.push([ep[2 * i], ep[2 * i + 1]])
    let next = 2 * n
    const out: Dict = { kind: 'fit_spline', points }
    if (flags & 1) {
      out.handle_start = [ep[next], ep[next + 1]]
      next += 2
    }
    if (flags & 2) out.handle_end = [ep[next], ep[next + 1]]
    return out
  }
  if (kind === 'point') return { x: ep[0], y: ep[1] }
  return {}
}

/**
 * `BuildDeps.postRegister`: register solved sketch state into the repo. No-ops
 * for features whose result carries no plane/topology/geometry (extrude,
 * fillet, ...), matching Python's key-presence checks.
 */
export function postRegister(
  globalRepo: Repository,
  featureId: string,
  feature: Dict,
  featureResult: Dict,
  featuresById: Record<string, Dict> = {},
): void {
  if (featureResult.status === 'exception') return

  // Variable features publish a named scalar. Register it by stable feature id
  // (`_var_<id>`) and by label so name-based queries resolve. Last registration
  // under a colliding label wins, matching the "last-wins" shadowing semantics.
  if (typeof featureResult.value === 'number') {
    const varName = String(feature.label ?? featureId)
    const payload = {
      type: 'variable',
      value: featureResult.value,
      expression: featureResult.expression,
      label: varName,
    }
    globalRepo.register('_var_' + featureId, payload)
    globalRepo.register(varName, payload)
  }

  clearFeatureGeometryRegistrations(globalRepo, featureId)

  if (featureResult.geometry !== undefined) {
    registerSolvedGeometrySlash(
      globalRepo,
      featureId,
      feature,
      featureResult.geometry as Record<string, unknown>,
    )
  }

  const pt = featureResult.plane_transform as { rotation: number[]; origin: number[] } | undefined
  if (pt) {
    globalRepo.register('_pt_' + featureId, frameFromPlaneTransform(pt))
  }
  // What the solve actually reached, beside its topology: a downstream feature
  // that merges this sketch's geometry into a body widens the kernel's face
  // merge by this much (kernel/precision.ts). Re-registered on every solve, the
  // same way `_topo_` is.
  const precision = precisionOfSolve(
    featureResult, featureId, featureDisplayName(feature, featureRows(featuresById)),
  )
  if (precision !== null) {
    globalRepo.register(precisionKey(featureId), precision)
  }
  if (featureResult.topology !== undefined) {
    globalRepo.register('_topo_' + featureId, featureResult.topology)
    if (pt) {
      const plane = frameFromPlaneTransform(pt) as unknown as PlaneLike
      const topology = featureResult.topology as Dict
      registerTopologySurfaces(globalRepo, topology, plane, featureId)
      registerTopologyEdges(globalRepo, topology, plane, featureId)
      registerTopologyVertices(globalRepo, topology, plane, featureId)
    }
    registerSketchFeature(globalRepo, featureId, featureResult)
  }
}

/**
 * Remove all geometry registrations previously made for a feature. Prevents ghost references when
 * entities are deleted and the feature is re-solved. Clears ancestral entries
 * keyed by the bare `@feature_id` tag (topology) or whose payload carries
 * `sketch_id == feature_id` (entity params), then the direct slash elements.
 */
export function clearFeatureGeometryRegistrations(globalRepo: Repository, featureId: string): void {
  const featureTag = ref(featureId)
  const eidsToRemove = new Set<string>()
  const keysToRemove: string[] = []

  for (const [key, entry] of [...globalRepo.ancestral]) {
    if (entry.set.has(featureTag)) {
      keysToRemove.push(key)
      for (const eid of entry.eids) eidsToRemove.add(eid)
      continue
    }
    for (const eid of entry.eids) {
      const payload = globalRepo.elements.get(eid)
      if (isDict(payload) && payload.sketch_id === featureId) {
        eidsToRemove.add(eid)
        keysToRemove.push(key)
        break
      }
    }
  }

  for (const eid of eidsToRemove) globalRepo.deleteElement(eid)
  for (const key of keysToRemove) globalRepo.deleteAncestral(key)
  globalRepo.clearBySketchId(featureId)
  // Direct solved-frame and topology records: a full rebuild can carry the
  // previous checkpoint's `_topo_` forward before this feature runs, so a
  // sketch that now produces no frame or topology (unplaced, failed) must drop
  // both rather than leave a ghost profile for downstream consumers.
  globalRepo.deleteElement('_pt_' + featureId)
  globalRepo.deleteElement('_topo_' + featureId)
  // The solve precision is a direct element, like `_pt_`; a re-solve overwrites
  // it, and clearing it here keeps a deleted sketch from leaving one behind.
  globalRepo.deleteElement(precisionKey(featureId))
}

/**
 * Register solved geometry under slash query paths (`@feature/entity/sub`). Accepts flat-param
 * arrays (the solver's output) or rich dicts. The hole leaf reads point `/xy` from here.
 */
function registerSolvedGeometrySlash(
  globalRepo: Repository,
  featureId: string,
  feature: Dict,
  geometry: Record<string, unknown>,
): void {
  const entities = new Map<string, Dict>()
  for (const e of (feature.entities as Dict[]) ?? []) entities.set(e.id as string, e)

  for (const [eid, val] of Object.entries(geometry)) {
    const entity = entities.get(eid)
    if (!entity) continue
    const kind = entity.kind as string
    const prefix = featureId + '/' + eid

    let params: number[]
    if (isDict(val)) {
      if (kind === 'line') {
        params = [...((val.start as number[]) ?? [0, 0]), ...((val.end as number[]) ?? [0, 0])]
      } else if (kind === 'circle') {
        params = [...((val.center as number[]) ?? [0, 0]), (val.radius as number) ?? 0]
      } else if (kind === 'arc') {
        const [cx, cy] = (val.center as number[]) ?? [0, 0]
        params = [cx, cy, (val.radius as number) ?? 0, (val.angle_start as number) ?? 0, (val.angle_end as number) ?? 0]
      } else if (kind === 'point') {
        params = [...((val.xy as number[]) ?? [0, 0])]
      } else {
        // The solver emits flat params for ellipse, spline and fit_spline; no
        // rich-dict shape exists for them, and inventing one would be a second
        // wire form to keep in step.
        continue
      }
    } else {
      params = [...(val as number[])]
    }

    globalRepo.register(prefix, { external_params: params, kind, sketch_id: featureId })
    // Every point key a constraint may name on this kind is published at the
    // same position, so a foreign-vertex projection of any of them resolves.
    // Arc, line, circle and point keep the paths they always had (`/xy` is read
    // by the hole leaf); the loop only adds the ellipse axis ends and the
    // spline/fit-spline points that were missing.
    const handles = entity.handles as 'start' | 'end' | 'both' | undefined
    const keys = entityPointKeys(kind, params.length, handles)
    if (keys === undefined) continue
    for (const key of keys) {
      const xy = entityPointXY(kind, params, key, handles)
      if (xy === undefined) continue
      globalRepo.register(prefix + '/' + key, { external_xy: xy, sketch_id: featureId })
    }
  }
}

/** Structural strict equality (mirrors Python `dict == dict`; no float tolerance). */
function payloadEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((x, i) => payloadEqual(x, b[i]))
  }
  if (isDict(a) && isDict(b)) {
    const ka = Object.keys(a)
    const kb = Object.keys(b)
    if (ka.length !== kb.length) return false
    return ka.every((k) => k in b && payloadEqual(a[k], b[k]))
  }
  return false
}

/**
 * Register an ancestral payload, skipping when an identical payload already
 * lives under the key. Without the skip, re-solves churn element ids
 * unnecessarily; the exact-key evict still prevents accumulation, but the
 * dedup keeps the registry stable across solves.
 */
function registerAncestralDeduped(
  globalRepo: Repository,
  ids: string[],
  payload: Record<string, unknown>,
): void {
  const entry = globalRepo.ancestral.get(canonical(ids))
  if (entry && entry.eids.some((eid) => payloadEqual(globalRepo.elements.get(eid), payload))) {
    return
  }
  evictAncestryAndRegister(globalRepo, ids, payload)
}

/**
 * Register each topology surface as a face-typed plane. Classifiers stay off the ancestral key (the
 * resolver scores them in a separate tier) and ride on the payload instead. The owning feature id is
 * stamped so the ordering guard gates later topology like any other registered element.
 */
function registerTopologySurfaces(
  globalRepo: Repository,
  topology: Dict,
  plane: PlaneLike,
  featureId: string,
): void {
  for (const surface of (topology.surfaces as Dict[]) ?? []) {
    const query = surface.query as string | undefined
    if (!query || !query.startsWith('?')) continue

    const boundary = (surface.boundary as LoopEdge[]) ?? []
    const worldOrigin = boundary.length
      ? sketchToWorld2d(loopCentroid(boundary), plane)
      : [...plane.origin]

    const [ids] = parseAncestry(query)
    const keyIds = ids.filter((i) => !isClassifierId(i))
    const classifiers = ids.filter(isClassifierId).map((i) => i.slice(1))
    const payload = {
      type: 'flatface',
      origin: worldOrigin,
      x_axis: [...plane.x_axis],
      y_axis: [...plane.y_axis],
      normal: [...plane.normal],
      classifiers,
      sketch_id: featureId,
    }
    registerAncestralDeduped(globalRepo, keyIds, payload)
  }
}

/** Register each topology edge with its ancestry query.
 *
 *  The second global-repo edge payload builder, and not projection-facing like
 *  `edgeAncestryPayload` (builderAncestry.ts): it registers sketch topology for
 *  downstream feature resolution, and its spline edges carry handles (`c1`/`c2`),
 *  not the sampled `points` a projection fits. */
function registerTopologyEdges(
  globalRepo: Repository,
  topology: Dict,
  plane: PlaneLike,
  featureId: string,
): void {
  for (const edge of (topology.edges as Dict[]) ?? []) {
    const query = edge.query as string | undefined
    if (!query || !query.startsWith('?')) continue

    const kind = (edge.kind as string) ?? 'line'
    const edgeData: Dict = {
      type: kind === 'line' ? 'straightedge' : 'edge',
      kind,
      start: sketchToWorld2d((edge.start as number[]) ?? [0, 0], plane),
      end: sketchToWorld2d((edge.end as number[]) ?? [0, 0], plane),
      sketch_id: featureId,
    }
    if ('center' in edge) {
      edgeData.center = sketchToWorld2d(edge.center as number[], plane)
      edgeData.radius = edge.radius
    }

    const [ids] = parseAncestry(query)
    registerAncestralDeduped(globalRepo, ids, edgeData)
  }
}

/** Register each topology vertex with its ancestry query. */
function registerTopologyVertices(
  globalRepo: Repository,
  topology: Dict,
  plane: PlaneLike,
  featureId: string,
): void {
  const allVertices: Record<string, Dict> = {
    ...((topology.vertices as Record<string, Dict>) ?? {}),
    ...((topology.intersection_points as Record<string, Dict>) ?? {}),
  }

  for (const [vid, v] of Object.entries(allVertices)) {
    const worldXy = sketchToWorld2d([(v.x as number) ?? 0, (v.y as number) ?? 0], plane)
    // make/parse round-trips to identity; the ancestor list is the registration key.
    const ids = featureId ? [vid, 'vertex', ref(featureId)] : [vid, 'vertex']
    const vertexData = {
      type: 'vertex',
      x: worldXy[0],
      y: worldXy[1],
      z: worldXy[2],
      sketch_id: featureId,
    }
    registerAncestralDeduped(globalRepo, ids, vertexData)
  }
}

/** Register the sketch feature itself as a sketch-feature entity. */
function registerSketchFeature(globalRepo: Repository, featureId: string, featureResult: Dict): void {
  if (!featureId || featureResult.topology === undefined) return
  globalRepo.registerAncestor([ref(featureId)], { type: 'sketch-feature', feature_id: featureId })
}
