// The hole leaf. Each location ref in the `sketch` list resolves to drill sites
// (sketch points, sketch vertices, or a whole sketch's points), and the hole
// drills a cylinder (blind depth or through-all) at every site and boolean-cuts
// it from the target body. Composite of the cut boolean + cylinder primitive.
//
// `toolOnly` is the pattern leaf's build: the same sites, direction vote and
// through_all span resolved against the real store, but the per-site cutters
// (the ones that actually cut) are compounded, fused where two bores overlap,
// and registered as one tool, so a pattern copy carries the hole's style, face
// roles and cosmetic thread instead of a redrawn circle.
//
// Each entry in the location list is a pick chip's raw value: a whole sketch
// (every non-construction POINT in it), ONE picked point entity, or ONE picked
// sketch vertex (`eid:sub`), all on one sketch. Every site takes the feature's
// `diameter`. A circle is a profile and not a drill site, so a whole-sketch
// pick ignores it and a pick that names one alone is refused with the
// extrude-cut alternative (the same cylinder through `add_extrude` with
// `operation: cut`). Construction point entities are skipped by a whole-sketch
// pick and refused when picked alone, while a vertex on a construction curve is
// allowed. `normalizeSketchRefs` / `parseSketchLocationRef` /
// `resolveLocationSites` / `drillSite` below are that rule; a pick that names
// no drill site is refused there by name.
//
// through_all sizes the cylinder from the target's edge-sampled AABB (bodyFrame).
// A vertex-only box is NOT a safe stand-in for one: an OCCT cylinder carries
// just two seam vertices, so its vertex box collapses radially and a radial
// through-hole sized from it under-penetrates by roughly the full diameter,
// leaving the far wall intact. Sampling the edges (the cap circles) recovers
// the true extent, matching Python's Bnd_Box-sized cylinder.

import { DisposeScope, drainList } from '../occ/disposeScope'
import type { OccModule, OccShape, OccSubShape, OccXYZ } from '../occ/occTypes'
import type { HandleTable } from '../occ/handleTable'
import type { PartSolid, BrepDiff } from '../types3d'
import type { Repository } from '../query'
import { parseSketchLocationRef, type SketchLocationRef } from './shared/partRef'
import { HOLE_SITE_WORDING } from './shared/drillSite'
import {
  pickedPointSite,
  pickedVertexSite,
  pointEntitySite,
  sketchPointSites,
  type SketchSite,
} from './shared/sketchPointSites'
import type { SketchNaming } from './shared/drillSite'
import { entityDisplayName, featureRows, sketchDisplayName } from '@/utils/core/displayNames'
import { resolvePart } from './shared/partResolution'
import { mergeBrepDiff } from './shared/brepDiff'
import {
  makeCylinder, makeCylinderWithFaces, makeLineEdge, makeWire, makeFaceFromWire,
  type CylinderFaces, type Vec3,
} from '../occ/primitives'
import { makeAxis } from '../occ/prismLineage'
import { SubShapeMap } from '../occ/subshapeIdentity'
import { holeFacePath, mintFaceUuid, type HoleFaceRole } from '../constructionName'
import { absolute, emitWire } from '../query'
import { partSpanAlong, projectedRadius } from './shared/partExtent'
import { sameEnum } from '../occ/enumValue'
import { booleanWithDiff, volumeOf } from '../occ/booleans'
import { volumeOfDefault } from '../occ/volume'
import { precisionCeilingWarning } from '../precision'
import { resplitPart } from './partSplit'
import { transferBooleanNames } from './booleanLineage'
import {
  canonicalFaces, carryFaceNames, emptyShapeNames, namesToArray, readPartNames, type ShapeNames,
} from '../occ/partNames'
import { boreFamily, threadResult, threadSitesOfPart } from './threadCarry'
import { DRILL_POINT_ANGLE, threadEntry } from '../threadTable'
import { MM_PER_LENGTH_UNIT } from '@/utils/lengthUnit'
import { DOC_GRID, round } from '@/utils/yamlMutations/helpers'
import type { LengthUnit, ThreadDisplayData, ThreadSiteData, ThreadSpec } from '@/types/cad'
import type { PlaneLike } from './shared/planes'
import { NeedsPickError, swallowUnlessTrap } from '../errors'
import { noProgress } from '../occ/defaultArgs'
import { timePhase } from '../occ/phaseTimer'
import { OCC_CONFUSION, TOL_LENGTH_SLACK, TOL_VOLUME_DEGENERATE } from '../solverConstants'

type Dict = Record<string, unknown>

/** The pattern leaf's tool build. The scratch store the solve registers into is
 *  empty, so the real store arrives here, and the hole's own recorded drill
 *  state (`holeDrillKey`) supplies the side, through span and cut sites; a
 *  document with no record falls back to the real body's role names. */
export interface HoleSolveContext {
  // The registry's variable context rides this slot for every leaf; naming its
  // two keys is what keeps `SolveVariableContext` assignable to this type (a
  // weak type with only `toolOnly` shares no property with it).
  variables?: Record<string, number>
  laterVariables?: Record<string, number>
  // The document's unit: the thread table is millimetres, the bore is not.
  hostLengthUnit?: LengthUnit
  toolOnly?: { parts: Record<string, PartSolid> }
}

/** One drill site the hole's own solve actually cut, with everything a repeat
 *  needs to rebuild the same cutter: the style-derived sizes, the through
 *  placement and the tapped run. Plain data, so it rides the repository
 *  snapshot through every checkpoint. */
export interface HoleDrillSite {
  // Stable site key: `eid` for a point entity, `eid:sub` for a vertex.
  eid: string
  radius: number
  center3d: Vec3
  countersinkDepth: number
  tipHeight: number
  airGap: number
  overhang: number
  thread: ThreadSiteData | null
}

/** The drill state a hole records under `holeDrillKey(featureId)` when it
 *  solves. A pattern's tool build reads it instead of the drilled body: the
 *  hole's own cut already removed the material a side probe looks for, and a
 *  later feature may have moved, split or removed the bore entirely. */
export interface HoleDrillRecord {
  axis: Vec3
  throughSpan: number
  throughMargin: number
  sites: HoleDrillSite[]
}

export const holeDrillKey = (featureId: string): string => '_hole_drill_' + featureId

interface HoleResult {
  [key: string]: unknown
  status: string
  body_id: string
  body_ids: string[]
  hole_count: number
  // The side the hole drilled, as resolved: a through hole under `normal` may
  // have voted `reverse`, which is otherwise only visible by measuring faces.
  direction: 'normal' | 'reverse'
  // The resolved drill axis, set only by the pattern's tool build so the leaf
  // can refuse a copy that would turn it.
  drill_axis?: Vec3
  // The cosmetic thread the drilled bores are for, if the feature names one: one
  // tapped run per drilled site, each naming its thread. A cosmetic thread
  // changes no geometry, so this rides the result rather than the body.
  thread?: ThreadDisplayData
}

/** A length for a warning: enough digits to read, no float noise. */
function roundForMessage(value: number): number {
  return Math.round(value * 1e4) / 1e4
}

/**
 * The cosmetic thread a hole's `thread` field names, or null. The doc schema
 * already checked the pair against the thread table at the boundary, so this
 * only refuses a spec a hand-built solve would otherwise carry into the result:
 * a missing designation, or a non-positive nominal or pitch.
 */
function readThreadSpec(raw: unknown): ThreadSpec | null {
  if (raw === null || raw === undefined) return null
  const spec = raw as Dict
  const designation = typeof spec.designation === 'string' ? spec.designation : ''
  const nominal = Number(spec.nominal ?? 0)
  const pitch = Number(spec.pitch ?? 0)
  if (designation === '') throw new Error('hole: a cosmetic thread needs a designation')
  if (!Number.isFinite(nominal) || nominal <= 0) throw new Error('hole: the thread nominal must be positive')
  if (!Number.isFinite(pitch) || pitch <= 0) throw new Error('hole: the thread pitch must be positive')
  return { designation, nominal, pitch }
}

/**
 * Why a bore does not fit its thread, or null from the tap drill to the nominal,
 * both included. A designation the table does not know has no tap drill, so only
 * its nominal limits it. The document stores the bore on `DOC_GRID` while an
 * inch limit falls between two steps, so a difference within one step is no
 * difference, and the message names the tap drill on that grid so it can be typed
 * back in. A warning only: the hole is the size the document asks for.
 */
export function boreRangeNote(thread: ThreadSpec, diameter: number, unit: LengthUnit): string | null {
  const entry = threadEntry(thread.designation)
  const nominal = thread.nominal / MM_PER_LENGTH_UNIT[unit]
  const tapDrill = entry === null ? null : entry.tapDrill / MM_PER_LENGTH_UNIT[unit]
  if (tapDrill !== null && diameter < tapDrill - DOC_GRID) {
    return `hole: the bore is narrower than the tap drill of ${thread.designation}, which is ${round(tapDrill)}`
  }
  if (diameter > nominal + DOC_GRID) {
    const drill = tapDrill === null ? '' : `; its tap drill is ${round(tapDrill)}`
    return `hole: the bore is wider than ${thread.designation}${drill}`
  }
  return null
}

/** A stored location list, or a legacy single string as a one-item list. */
function normalizeSketchRefs(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((ref): ref is string => typeof ref === 'string' && ref.trim() !== '')
  }
  if (typeof raw === 'string' && raw.trim() !== '') return [raw]
  return []
}

/** The entity part of a site key (`eid:sub` names the entity `eid`). */
function siteEntityId(siteKey: string): string {
  const colon = siteKey.indexOf(':')
  return colon < 0 ? siteKey : siteKey.slice(0, colon)
}

/**
 * Where one site puts a drill, or null when the solver left it without
 * geometry (the caller counts those as skipped). A point entity reads `/xy`;
 * a vertex reads the slash path of its key (`start`, `center`, ...).
 */
function drillSite(
  globalRepo: Repository,
  sketchId: string,
  site: SketchSite,
): { xy: number[] } | null {
  const suffix = site.sub === null ? 'xy' : site.sub
  const entry = globalRepo.elements.get(`${sketchId}/${site.entityId}/${suffix}`) as Dict | undefined
  if (entry === undefined) return null
  return { xy: entry.external_xy as number[] }
}

/** The entities one location entry resolves to: a whole sketch's points, one
 *  picked point entity, or one picked vertex. The rule and its refusals live in
 *  shared/sketchPointSites.ts so the instance pattern can take vertices later.
 *  `names` carries the sketch row and the document's feature list, so a refusal
 *  names them by display name. */
function resolveLocationSites(
  location: SketchLocationRef,
  entities: Dict[],
  sketchId: string,
  names: SketchNaming,
): SketchSite[] {
  try {
    if (location.kind === 'sketch') {
      return sketchPointSites(entities, sketchId, HOLE_SITE_WORDING, names).map(pointEntitySite)
    }
    if (location.kind === 'entity') {
      return [pointEntitySite(
        pickedPointSite(entities, sketchId, location.entityId, HOLE_SITE_WORDING, names),
      )]
    }
    return [pickedVertexSite(
      entities, sketchId, location.entityId, location.sub, HOLE_SITE_WORDING, names,
    )]
  } catch (e) {
    // A kernel trap must escape unwrapped; only the site rule's own sentence
    // takes the leaf name.
    swallowUnlessTrap(e)
    throw new Error('hole: ' + (e instanceof Error ? e.message : String(e)))
  }
}

/** The sentence name for one resolved site: the entity's display name, with
 *  the vertex key when the site is a vertex. */
function siteDisplayName(site: SketchSite, sketchFeature: Dict): string {
  const entity = entityDisplayName(sketchFeature, site.entityId) ?? 'a drill site'
  if (site.sub === null || site.sub === 'xy') return entity
  return `${site.sub} of ${entity}`
}

/**
 * The source a projected sketch entity was projected from, or null when the
 * entity carries no `projection` constraint.
 *
 * Since projection-constraint a projected point is an ordinary point held by
 * that constraint, so the projection itself is a drill site. When a second
 * point sits on it, naming what the kept site is projected from is what tells
 * the author which of the two the recipe wanted.
 */
function projectionSourceOf(sketchFeature: Dict, entityId: string): string | null {
  const constraints = (sketchFeature.constraints as Dict[] | undefined) ?? []
  for (const constraint of constraints) {
    if (constraint.kind !== 'projection' || typeof constraint.target !== 'string') continue
    const source = constraint.source
    // The stored target is the entity's own operand spelling, so strip its
    // sigil rather than minting one: this only reads the constraint.
    if (constraint.target.replace(/^\$/, '') === entityId && typeof source === 'string' && source !== '') {
      return source
    }
  }
  return null
}

/**
 * A projection's source as a sentence subject. The raw ref can carry a sketch
 * and an entity id, so it is never printed; the name follows the same scheme as
 * every other row.
 */
function projectionSourceName(
  source: string,
  sketch: Dict,
  featuresById: Record<string, Dict>,
): string {
  const rows = featureRows(featuresById)
  if (source === '@builtin_origin') return 'the document origin'
  if (source.startsWith('@builtin_plane_')) return 'a builtin plane'
  if (source.startsWith('$')) return entityDisplayName(sketch, source.slice(1)) ?? 'the sketch'
  if (source.startsWith('@')) {
    const [sourceSketchId, sourceEid] = source.slice(1).split('/')
    if (sourceEid === undefined || sourceEid === '') return 'a picked sketch'
    return `${entityDisplayName(featuresById[sourceSketchId ?? ''], sourceEid) ?? 'a projected entity'} `
      + `of ${sketchDisplayName(sourceSketchId ?? '', rows)}`
  }
  if (source.startsWith('?') || source.startsWith('face:') || source.startsWith('edge:')) {
    return 'a part face or edge'
  }
  return 'the picked source'
}

/**
 * Construction names for one drill site's cutter, keyed by its faces before the
 * cut: the bore wall, the mouth (the cutter's start disc), the floor (its end
 * disc), and for a widened mouth the counterbore's wall and step floor or the
 * countersink's cone, and for a drill-point blind hole the tip cone in place of
 * the floor. A through_all cutter starts backed off outside the body and ends
 * past it, so only a blind hole's floor or tip, or a mouth at a site inside
 * the body, ever survives the cut; the names are minted for every role anyway,
 * since which survive is the boolean's to say. The roles come from the cutter
 * primitives themselves, never from where a face sits, and the uuid from the
 * hole, the site and the role, so a bore is the same bore whatever other sites
 * the hole drills and in whatever order. The site's sketch entity is the
 * ancestry, as a profile entity is a prism side face's.
 */
function cutterNames(
  holeId: string,
  sketchId: string,
  entityId: string,
  siteKey: string,
  roles: SubShapeMap<HoleFaceRole>,
): { faceNames: SubShapeMap<string>; faceAncestry: Record<string, string[]>; capAncestry: Record<string, string[]> } {
  const faceNames = new SubShapeMap<string>()
  const faceAncestry: Record<string, string[]> = {}
  // A cutter's bore/floor/mouth come from the drill site's entity, and a
  // cylinder cap path names no cap here (every role is a generated face), so
  // there is no whole-profile net to carry.
  const capAncestry: Record<string, string[]> = {}
  const site = `${sketchId}/${siteKey}`
  const token = emitWire(absolute(sketchId, entityId))
  for (const [face, role] of roles.entries()) {
    const uuid = mintFaceUuid(holeFacePath(holeId, site, role))
    faceNames.set(face, uuid)
    faceAncestry[uuid] = [token]
  }
  return { faceNames, faceAncestry, capAncestry }
}

/** One cutter's face roles, keyed by the primitive's faces before the cut. */
export interface Cutter {
  shape: OccShape
  roles: SubShapeMap<HoleFaceRole>
}

/** The bore cylinder's roles: its wall and end disc, plus the start disc as the
 *  mouth. Kept for a simple hole with no drill point, which stays the plain
 *  cylinder primitive. */
function cylinderRoles(faces: CylinderFaces, wall: HoleFaceRole, end: HoleFaceRole): SubShapeMap<HoleFaceRole> {
  const roles = new SubShapeMap<HoleFaceRole>()
  roles.set(faces.lateral as OccSubShape, wall)
  roles.set(faces.top as OccSubShape, end)
  roles.set(faces.bottom as OccSubShape, 'mouth')
  return roles
}

/** The X direction `gp_Ax2(location, axis)` picks in `cylinderBuilder`
 *  (`occ/primitives.ts`), so a revolved cutter's cylinder seams land in the
 *  same axial half-plane as the fused cutter's cylinder seams did. */
function cylinderFrameX(oc: OccModule, scope: DisposeScope, origin: Vec3, axis: Vec3): Vec3 {
  const ax2 = scope.track(new oc.gp_Ax2_4(
    scope.track(new oc.gp_Pnt_3(origin[0], origin[1], origin[2])),
    scope.track(new oc.gp_Dir_5(axis[0], axis[1], axis[2])),
  ))
  const x = scope.track(ax2.XDirection())
  return [x.X(), x.Y(), x.Z()]
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function unit3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2])
  return [v[0] / len, v[1] / len, v[2] / len]
}

/**
 * One site's whole cut tool. A simple hole with no drill point is the plain
 * bore cylinder. Every other style is ONE closed half-profile through the
 * drill axis, revolved 360 degrees: from the far end its segments are the tip
 * cone or floor, the bore wall, then for a counterbore the step floor annulus
 * and step wall, or for a countersink the sink cone, and finally the mouth
 * disc. Building it as a revolve avoids the boolean fuse the old cutter ran
 * per site; the revolve's own `Generated(profileEdge)` history names each face
 * with its `HoleFaceRole`. The profile plane is spanned by the axis and the
 * same X direction the bore cylinder's `gp_Ax2` picks, so cylinder seams match.
 *
 * `start` and `boreAxis` place the bore (backed off across any air gap for a
 * through hole); `mouth` and `mouthAxis` place the widened mouth, measured from
 * the drill site's plane INTO the material. The solve passes one axis for both:
 * the hole drills one way. `airGap` is how far the entry face sits below the
 * sketch plane and `overhang` how far past the plane the tool reaches (the gap
 * plus a hair), so the mouth is opened at full width at the FACE, with its
 * depth measured from there. Both are zero for a blind hole, whose mouth is on
 * the face, and for a through hole whose plane already touches the material.
 *
 * `tipHeight` is a blind bore's drill-point cone, extending past the bore's end
 * so the depth stays measured to the shoulder (the full-diameter part); zero
 * keeps the flat floor.
 */
export function buildCutter(
  oc: OccModule,
  scope: DisposeScope,
  style: string,
  start: Vec3,
  boreAxis: Vec3,
  mouth: Vec3,
  mouthAxis: Vec3,
  airGap: number,
  overhang: number,
  radius: number,
  boreLength: number,
  cbRadius: number,
  cbDepth: number,
  coneHeight: number,
  tipHeight: number,
): Cutter {
  return timePhase('hole.cutter', () => {
    if (style === 'simple' && tipHeight <= 0) {
      const bore = makeCylinderWithFaces(oc, scope, start, boreAxis, radius, boreLength)
      return { shape: scope.track(bore.shape), roles: cylinderRoles(bore.faces, 'bore', 'floor') }
    }
    const dir = unit3(boreAxis)
    const xDir = cylinderFrameX(oc, scope, start, boreAxis)
    const pointAt = (u: number, v: number): Vec3 => [
      start[0] + dir[0] * v + xDir[0] * u,
      start[1] + dir[1] * v + xDir[1] * u,
      start[2] + dir[2] * v + xDir[2] * u,
    ]
    const widenedStart = backAlong(mouth, mouthAxis, overhang)
    const vMouth = dot3([widenedStart[0] - start[0], widenedStart[1] - start[1], widenedStart[2] - start[2]], dir)
    const reach = overhang + airGap
    const hasTip = tipHeight > 0
    const vStep = vMouth + reach + cbDepth
    const vJoin = vMouth + coneHeight + reach
    if (hasTip) {
      // The drill point sits at the bore's end; a widened mouth that reaches
      // the shoulder would leave no bore wall and make the profile self-cross.
      const pastShoulder = style === 'counterbore'
        ? vStep >= boreLength - OCC_CONFUSION
        : style === 'countersink' && vJoin >= boreLength - OCC_CONFUSION
      if (pastShoulder) {
        throw new Error('hole: a drill-point cutter needs its widened mouth above the bore shoulder')
      }
    }
    // Profile points are (radius from the axis, distance along the axis from
    // the bore's start); the last edge closes the loop along the axis.
    const points: Array<[number, number]> = []
    const roles: Array<HoleFaceRole | null> = []
    const push = (u: number, v: number): void => { points.push([u, v]) }

    if (style === 'counterbore') {
      if (!hasTip && vStep >= boreLength) {
        // The wider step reaches at least the bore's far end, so the union is
        // the step cylinder alone and its end is one full step_floor disc.
        push(0, vStep)
        push(cbRadius, vStep)
        push(cbRadius, vMouth)
        push(0, vMouth)
        roles.push('step_floor', 'step_wall', 'mouth', null)
      } else {
        if (hasTip) {
          push(0, boreLength + tipHeight)
          push(radius, boreLength)
          roles.push('tip')
        } else {
          push(0, boreLength)
          push(radius, boreLength)
          roles.push('floor')
        }
        push(radius, vStep)
        roles.push('bore')
        push(cbRadius, vStep)
        roles.push('step_floor')
        push(cbRadius, vMouth)
        roles.push('step_wall')
        push(0, vMouth)
        roles.push('mouth', null)
      }
    } else if (style === 'countersink') {
      const slope = (cbRadius - radius) / coneHeight
      const rMouth = cbRadius + reach * slope
      if (!hasTip && vJoin >= boreLength) {
        // The sink cone reaches or runs past the bore's far end, so the union
        // is the cone frustum alone; at exact equality its far disc is the
        // bore's floor, past it the unnamed end of the cone.
        const farRole: HoleFaceRole | null = Math.abs(vJoin - boreLength) <= OCC_CONFUSION ? 'floor' : null
        push(0, vJoin)
        push(radius, vJoin)
        push(rMouth, vMouth)
        push(0, vMouth)
        roles.push(farRole, 'sink', 'mouth', null)
      } else {
        if (hasTip) {
          push(0, boreLength + tipHeight)
          push(radius, boreLength)
          roles.push('tip')
        } else {
          push(0, boreLength)
          push(radius, boreLength)
          roles.push('floor')
        }
        push(radius, vJoin)
        roles.push('bore')
        push(rMouth, vMouth)
        roles.push('sink')
        push(0, vMouth)
        roles.push('mouth', null)
      }
    } else {
      // A simple hole whose only extra shape is the drill point.
      push(0, boreLength + tipHeight)
      push(radius, boreLength)
      push(radius, 0)
      push(0, 0)
      roles.push('tip', 'bore', 'mouth', null)
    }

    // Wind the profile counterclockwise in its plane: the revolved faces then
    // carry the same orientation (and seam-edge traversal direction) as the
    // cylinder primitives the old fused cutter used, so edge geometry
    // fingerprints stay unchanged.
    const n = points.length
    const reversedPoints = points.slice().reverse()
    const reversedRoles = roles.map((_, i) => roles[(2 * n - 2 - i) % n])
    points.length = 0
    points.push(...reversedPoints)
    roles.length = 0
    roles.push(...reversedRoles)
    const edges: OccSubShape[] = []
    for (let i = 0; i < points.length; i++) {
      const a = pointAt(points[i][0], points[i][1])
      const next = points[(i + 1) % points.length]
      const b = pointAt(next[0], next[1])
      edges.push(scope.track(makeLineEdge(oc, scope, a, b)) as OccSubShape)
    }
    const wire = scope.track(makeWire(oc, scope, edges, { requireClosed: true }))
    const face = scope.track(makeFaceFromWire(oc, scope, wire))
    const axle = makeAxis(oc, scope, start, dir)
    const builder = scope.track(new oc.BRepPrimAPI_MakeRevol_1(face, axle, 2 * Math.PI, true))
    if (!builder.IsDone()) throw new Error('hole: the cutter revolve did not complete')
    const shape = scope.track(builder.Shape())

    // Roles come from the revolve's own history: every profile edge except the
    // axis closes one face. Read the face's edges so an orientation fix cannot
    // leave the queried edges detached from the face builder kept.
    const E = oc.TopAbs_ShapeEnum
    const solidFaces: OccSubShape[] = []
    const faceExp = scope.track(new oc.TopExp_Explorer_2(shape, E.TopAbs_FACE, E.TopAbs_SHAPE))
    for (; faceExp.More(); faceExp.Next()) {
      const raw = scope.track(faceExp.Current())
      solidFaces.push(scope.track(oc.TopoDS.Face_1(raw)) as OccSubShape)
    }
    const faceEdges: OccShape[] = []
    const edgeExp = scope.track(new oc.TopExp_Explorer_2(face, E.TopAbs_EDGE, E.TopAbs_SHAPE))
    for (; edgeExp.More(); edgeExp.Next()) {
      const raw = scope.track(edgeExp.Current())
      faceEdges.push(scope.track(oc.TopoDS.Edge_1(raw)))
    }
    // ShapeFix_Face may rebuild the wire's edges, so a face edge need not be
    // the same proxy as the profile edge that made it; match by its endpoints
    // in the profile instead.
    const edgeEnds = (edge: OccShape): [Vec3, Vec3] | null => {
      const verts: Vec3[] = []
      const exp = scope.track(new oc.TopExp_Explorer_2(edge, E.TopAbs_VERTEX, E.TopAbs_SHAPE))
      for (; exp.More(); exp.Next()) {
        const v = scope.track(oc.TopoDS.Vertex_1(scope.track(exp.Current())))
        const p = scope.track(oc.BRep_Tool.Pnt(v))
        verts.push([p.X(), p.Y(), p.Z()])
      }
      if (verts.length < 2) return null
      return [verts[0], verts[verts.length - 1]]
    }
    const d2 = (a: Vec3, b: Vec3): number =>
      (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2
    const profileA: Vec3[] = []
    const profileB: Vec3[] = []
    for (let i = 0; i < points.length; i++) {
      const a = pointAt(points[i][0], points[i][1])
      const next = points[(i + 1) % points.length]
      profileA.push(a)
      profileB.push(pointAt(next[0], next[1]))
    }
    const matchTol2 = (OCC_CONFUSION * 10) ** 2
    const expectedRoles = new Set(roles.filter((role): role is HoleFaceRole => role !== null))
    const mappedRoles = new Set<HoleFaceRole>()
    const roleMap = new SubShapeMap<HoleFaceRole>()
    for (const edge of faceEdges) {
      const ends = edgeEnds(edge)
      let role: HoleFaceRole | null = null
      let best = Number.POSITIVE_INFINITY
      if (ends !== null) {
        for (let i = 0; i < points.length; i++) {
          const dist = Math.min(
            d2(ends[0], profileA[i]) + d2(ends[1], profileB[i]),
            d2(ends[0], profileB[i]) + d2(ends[1], profileA[i]),
          )
          if (dist < best) {
            best = dist
            role = roles[i]
          }
        }
      }
      if (best > matchTol2 || role === null) continue
      const generated = drainList(scope, builder.Generated(edge))
      let mapped = false
      for (const g of generated) {
        const gExp = scope.track(new oc.TopExp_Explorer_2(g, E.TopAbs_FACE, E.TopAbs_SHAPE))
        for (; gExp.More(); gExp.Next()) {
          const raw = scope.track(gExp.Current())
          const genFace = scope.track(oc.TopoDS.Face_1(raw)) as OccSubShape
          const solidFace = solidFaces.find((candidate) => candidate.IsSame(genFace))
          if (solidFace === undefined) {
            throw new Error(`hole: the cutter revolve's ${role} face is not on the solid`)
          }
          roleMap.set(solidFace, role)
          mappedRoles.add(role)
          mapped = true
        }
      }
      if (!mapped) throw new Error(`hole: the cutter revolve generated no face for the ${role} role`)
    }
    for (const role of expectedRoles) {
      if (!mappedRoles.has(role)) throw new Error(`hole: the cutter revolve mapped no face for the ${role} role`)
    }
    return { shape, roles: roleMap }
  })
}

/** `point` moved `distance` back along `axis` (toward the air side). */
function backAlong(point: Vec3, axis: Vec3, distance: number): Vec3 {
  return [
    point[0] - axis[0] * distance,
    point[1] - axis[1] * distance,
    point[2] - axis[2] * distance,
  ]
}

/** The one tool shape a tool-mode hole registers: a compound of the per-site
 *  cutters. The downstream boolean takes it like any other tool, and the
 *  faces keep the names each cutter's roles minted. */
function compoundOf(oc: OccModule, scope: DisposeScope, shapes: readonly OccShape[]): OccShape {
  const compound = scope.track(new oc.TopoDS_Compound())
  const builder = scope.track(new oc.BRep_Builder())
  builder.MakeCompound(compound)
  for (const shape of shapes) builder.Add(compound, shape)
  return compound
}

/** How far `mouth` sits outside the body's AABB on its AIR side, along `dir`
 *  (which points into the material). The air side is the -dir end, so the mouth
 *  is outside the box when its projection along `dir` falls below the box's
 *  minimum. A mouth on or inside the AABB returns zero. */
function airGapAlong(frame: { center: Vec3; half: Vec3 }, mouth: Vec3, dir: Vec3): number {
  const centre = frame.center[0] * dir[0] + frame.center[1] * dir[1] + frame.center[2] * dir[2]
  const atMouth = mouth[0] * dir[0] + mouth[1] * dir[1] + mouth[2] * dir[2]
  const gap = (centre - projectedRadius(frame, dir)) - atMouth
  return gap > 0 ? gap : 0
}

/** How far the AABB lies ahead of `mouth` along `dir`: the length a probe must
 *  span to reach the body from a mouth outside the box, and no more. */
function reachAlong(frame: { center: Vec3; half: Vec3 }, mouth: Vec3, dir: Vec3): number {
  const centre = frame.center[0] * dir[0] + frame.center[1] * dir[1] + frame.center[2] * dir[2]
  const atMouth = mouth[0] * dir[0] + mouth[1] * dir[1] + mouth[2] * dir[2]
  return Math.max(0, (centre + projectedRadius(frame, dir)) - atMouth)
}

/** Which side of the sketch plane a through hole drills: along the plane
 *  normal, or against it. */
type DrillSide = 'normal' | 'reverse'

/** What one site's side probe saw: material on one side only (that side), on
 *  both (the plane runs through the body there), or on neither (out of reach). */
type SideProbe = DrillSide | 'both' | 'none'

/** Where a site's material lies relative to the sketch plane, read by probing a
 *  bore-radius cylinder either way along the plane `normal`. A face sketch
 *  registers the face's OUTWARD normal, so the authored axis points out of the
 *  body there, and only the probe can tell which side the material is on.
 *
 *  Each probe reaches as far as the body's AABB along its direction, not just
 *  the mouth depth: a sketch plane can sit further above the entry face than
 *  the counterbore is deep, and a short probe would then miss on both sides and
 *  leave the side undecided. */
function probeSide(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  frame: { center: Vec3; half: Vec3 },
  mouth: Vec3,
  normal: Vec3,
  radius: number,
  depth: number,
): SideProbe {
  const away = normal.map((n) => -n) as Vec3
  const forwardHits = probeHits(oc, scope, shape, mouth, normal, radius, reachAlong(frame, mouth, normal) + depth)
  const backwardHits = probeHits(oc, scope, shape, mouth, away, radius, reachAlong(frame, mouth, away) + depth)
  if (forwardHits && backwardHits) return 'both'
  if (forwardHits) return 'normal'
  return backwardHits ? 'reverse' : 'none'
}

/** Whether a bore-radius probe of `length` along `dir` meets the body. A mouth
 *  on the AABB's limit has nothing ahead of it on that side, and a simple hole
 *  adds no mouth depth, so the probe would be a zero-height cylinder: that side
 *  holds no material by construction, and the degenerate solid is never built
 *  (a failed Common reads as a hit in `intersects`). */
function probeHits(
  oc: OccModule, scope: DisposeScope, shape: OccShape, mouth: Vec3, dir: Vec3, radius: number, length: number,
): boolean {
  if (!(length > TOL_LENGTH_SLACK)) return false
  const probe = makeCylinder(oc, scope, mouth, dir, radius, length)
  const { hit } = intersects(oc, shape, probe)
  scope.release(probe)
  return hit
}

/**
 * The one side a through hole drills at every site, and the sites that leave
 * material on the other side of the plane uncut.
 *
 * The side is the feature's, not each site's, so one hole never opens its
 * counterbores on two sides: a site the probe cannot decide (the plane runs
 * through the body there) follows the sites that can. Those vote and every
 * site drills the winner; a tie, or no deciding site, keeps `normal`, the side
 * the document names.
 */
function resolveDrillSide(probes: Array<{ eid: string; probe: SideProbe }>): {
  side: DrillSide
  otherSide: string[]
} {
  let normalVotes = 0
  let reverseVotes = 0
  for (const { probe } of probes) {
    if (probe === 'normal') normalVotes++
    else if (probe === 'reverse') reverseVotes++
  }
  const side: DrillSide = reverseVotes > normalVotes ? 'reverse' : 'normal'
  const otherSide = probes
    .filter(({ probe }) => probe === 'both' || (probe !== 'none' && probe !== side))
    .map(({ eid }) => eid)
  return { side, otherSide }
}

/**
 * Whether one site's tool built along `axis` would remove material: build it,
 * probe it, drop it. The opposite-direction check a blind miss runs before it
 * warns; the cut itself is never attempted, so only the verdict leaves here.
 */
function cutterReaches(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  style: string,
  mouth: Vec3,
  axis: Vec3,
  radius: number,
  depth: number,
  cbRadius: number,
  cbDepth: number,
  coneHeight: number,
  tipHeight: number,
): boolean {
  const probe = buildCutter(
    oc, scope, style, mouth, axis, mouth, axis, 0, 0, radius, depth, cbRadius, cbDepth, coneHeight, tipHeight,
  )
  const { hit } = intersects(oc, shape, probe.shape)
  scope.release(probe.shape)
  return hit
}

/** Whether `tool` shares any volume with `shape`, and the shared volume read.
 *
 *  The same bare BRepAlgoAPI_Common probe partOps and boolean run before a cut
 *  to skip disjoint tools. The cut's BrepDiff cannot decide this: a disjoint
 *  cut still writes a NON-empty diff because OCC's history marks the whole
 *  tool as deleted, which reads as "material removed" even though the body is
 *  untouched. A failed probe is not evidence of disjointness (mirror partOps),
 *  so the cut proceeds and surfaces its own failure; its `shared` read is null
 *  then, so a caller never hands the gate a value from a failed probe.
 *
 *  `shared` is the same `volumeOf(Common(shape, tool))` the soundness gate's
 *  cheap read computes, so a cut can pass it back as `knownShared` instead of
 *  building the Common twice. The tool volume only scales a tiny relative hit
 *  threshold, never a material verdict, so it uses the default rule. */
function intersects(oc: OccModule, shape: OccShape, tool: OccShape): { hit: boolean; shared: number | null } {
  return timePhase('hole.probe', () => {
    const probe = new DisposeScope()
    try {
      const algo = probe.track(new oc.BRepAlgoAPI_Common_1())
      const args = probe.track(new oc.TopTools_ListOfShape_1())
      args.Append_1(shape)
      const tools = probe.track(new oc.TopTools_ListOfShape_1())
      tools.Append_1(tool)
      algo.SetArguments(args)
      algo.SetTools(tools)
      algo.SetToFillHistory(false)
      algo.Build(noProgress(oc))
      if (!algo.IsDone()) return { hit: true, shared: null }
      const inter = algo.Shape()
      probe.track(inter)
      // Budget relative to the tool's own volume: a real hit is a piece of the
      // tool, and OCC integrates it with error that scales with the shape, so a
      // 1000x copy of the same probe clears the same fraction of itself. A tool
      // that integrates to zero mass clears only a floored budget: the bare
      // fraction would read 0 >= 0 as a hit for a degenerate probe, and a failed
      // Common already reads as a hit elsewhere.
      const toolVolume = Math.abs(volumeOfDefault(oc, probe, tool))
      const floor = TOL_VOLUME_DEGENERATE * TOL_VOLUME_DEGENERATE  // breaks the 0 >= 0 tie only
      const shared = Math.abs(volumeOf(oc, probe, inter))
      return { hit: shared >= Math.max(TOL_VOLUME_DEGENERATE * toolVolume, floor), shared }
    } catch (e) {
      swallowUnlessTrap(e)
      return { hit: true, shared: null }
    } finally {
      probe.dispose()
    }
  })
}

/**
 * The body a hole with no authored target drills into: the one its sites sit on
 * or in. A face sketch's sites lie ON the face they were sketched on, so a
 * boundary hit counts (the enclosure's lid is not the first body); a plane
 * sketch floating above the part classifies OUT everywhere, and the old
 * first-body default still answers, with the existing miss warning if it is
 * the wrong body.
 *
 * The best score wins, first body on a tie, so the choice follows the geometry
 * rather than the store order.
 */
function defaultTargetPart(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  partStore: Record<string, PartSolid>,
  sites: ReadonlyArray<{ center3d: Vec3 }>,
): PartSolid | null {
  if (sites.length === 0) return null
  const shaped = Object.values(partStore).filter(part => part.shape !== null)
  // One candidate needs no classification, which is also the common case.
  if (shaped.length === 1) return shaped[0]
  const state = oc.TopAbs_State
  let best: PartSolid | null = null
  let bestScore = 0
  for (const part of shaped) {
    if (part.shape === null) continue
    const shape = table.get<OccShape>(part.shape)
    let score = 0
    for (const site of sites) {
      const [x, y, z] = site.center3d
      try {
        const probe = scope.track(new oc.gp_Pnt_3(x, y, z)) as OccXYZ
        const classifier = scope.track(new oc.BRepClass3d_SolidClassifier_3(shape, probe, OCC_CONFUSION))
        const verdict = classifier.State()
        if (sameEnum(verdict, state.TopAbs_IN)) score += 2
        else if (sameEnum(verdict, state.TopAbs_ON)) score += 1
      } catch (e) {
        swallowUnlessTrap(e)
        // A body whose shape is not a classifiable solid cannot claim a site;
        // the first-body fallback still answers and the cut names its own
        // failure, as it did before the default followed the sites.
      }
    }
    if (score > bestScore) {
      best = part
      bestScore = score
    }
  }
  return best
}

/**
 * Solve a hole feature into the body store (mirrors `_solve_hole`).
 *
 * The result's accounting split: a site is MISSED when it had geometry but the
 * boolean removed nothing. A site whose own cutter lies inside an earlier site's
 * bore is SWALLOWED instead: the earlier cut already removed that material, so
 * the site is a warning with the delete/move remedy, not a miss. `hole_count` is
 * sites that removed material (placed minus missed minus swallowed). A hole
 * where SOME sites cut and some missed is `partial` and names the missed sites;
 * a swallowed site never makes the hole partial. A hole where every site missed
 * keeps `status: 'ok'` with a solver warning (the body is unchanged, and a
 * warning beats the old silent ok), matching the partOps warning-with-ok
 * convention. `partial` is reserved for the mixed case. A hole that consumes the
 * whole body (a through-hole wider than the body) goes through resplitBody's
 * deletion path: the body leaves the store and the result reports it with
 * `body_ids: []`.
 */
export function solveHole(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  featuresById: Record<string, Dict>,
  solveContext?: HoleSolveContext,
): HoleResult {
  const sub = (feature.hole as Dict) ?? {}
  const featureId = (feature.id as string) ?? ''
  // Tool mode: the pattern leaf's forced build. It registers one compound tool
  // into the empty `partStore` and reads sites, direction and through_all span
  // from the real store, so the copies carry the tool the source cut with.
  const toolParts = solveContext?.toolOnly?.parts
  const targetStore = toolParts ?? partStore
  const toolOnly = toolParts !== undefined
  const sketchRefs = normalizeSketchRefs(sub.sketch)
  // An empty sketch is a half-configured feature, not a bad ref: name the
  // missing piece instead of letting the plane lookup report `_pt_` by itself.
  if (sketchRefs.length === 0) throw new NeedsPickError('hole: the hole needs a sketch')
  const featureOrder = Object.keys(featuresById)
  const sketchIds = new Set(featureOrder.filter((id) => {
    const row = featuresById[id]
    return row?.kind === 'sketch' || Array.isArray(row?.entities)
  }))
  const rows = featureRows(featuresById)
  const locations: SketchLocationRef[] = sketchRefs.map((ref) => {
    const parsed = parseSketchLocationRef(ref, sketchIds)
    if (parsed !== null) return parsed
    if (ref.startsWith('?') || (ref.startsWith('@') && ref.includes('/'))) {
      throw new Error('hole: a body face cannot be a hole location; pick sketch points, vertices or a sketch')
    }
    throw new Error(`hole: ${sketchDisplayName(ref, rows)} has no plane transform registered`)
  })
  const sketchId = locations[0].sketchId
  for (const location of locations) {
    if (location.sketchId !== sketchId) {
      throw new Error(`hole: locations must all be on ${sketchDisplayName(sketchId, rows)}`)
    }
  }
  const diameter = Number(sub.diameter ?? 10.0)
  const depthMode = (sub.depth_mode as string) ?? 'blind'
  const depth = Number(sub.depth ?? 10.0)
  const direction = (sub.direction as string) ?? 'normal'
  const targetRef = (sub.target as string) ?? ''
  const thread = readThreadSpec(sub.thread)
  // Absent means the whole bore. Only a threaded hole reads it, so a stale
  // value left behind by switching the thread off cannot refuse a plain hole.
  const threadDepth = thread !== null && sub.thread_depth !== undefined && sub.thread_depth !== null
    ? Number(sub.thread_depth)
    : null
  const style = (sub.style as string) ?? 'simple'
  const cbDiameter = Number(sub.cb_diameter ?? 0)
  const cbDepth = Number(sub.cb_depth ?? 0)
  const csAngle = Number(sub.cs_angle ?? 90)
  // The blind bore's bottom: flat, or the cone a twist drill leaves. A through
  // hole has no bottom, so it never reads either field.
  const tip = (sub.tip as string) ?? 'flat'
  const tipAngle = Number(sub.tip_angle ?? DRILL_POINT_ANGLE)

  if (!Number.isFinite(diameter) || diameter <= 0) throw new Error('hole: diameter must be positive')
  if (depthMode !== 'through_all') {
    if (!Number.isFinite(depth) || depth <= 0) throw new Error('hole: depth must be positive')
  }
  if (style !== 'simple' && style !== 'counterbore' && style !== 'countersink') {
    throw new Error(`hole: style '${style}' is not simple, counterbore or countersink`)
  }
  if (style !== 'simple') {
    if (!Number.isFinite(cbDiameter) || cbDiameter <= 0) {
      throw new Error(`hole: a ${style} needs a positive cb_diameter`)
    }
  }
  if (style === 'counterbore') {
    if (!Number.isFinite(cbDepth) || cbDepth <= 0) throw new Error('hole: a counterbore needs a positive cb_depth')
    if (depthMode !== 'through_all' && cbDepth >= depth) {
      throw new Error(`hole: the counterbore depth ${cbDepth} must be less than the blind hole depth ${depth}`)
    }
  }
  if (style === 'countersink') {
    if (!Number.isFinite(csAngle) || csAngle <= 0 || csAngle >= 180) {
      throw new Error(`hole: the countersink angle ${csAngle} must be between 0 and 180 degrees`)
    }
  }
  if (threadDepth !== null && (!Number.isFinite(threadDepth) || threadDepth <= 0)) {
    throw new Error('hole: thread_depth must be positive')
  }
  if (tip !== 'flat' && tip !== 'drill_point') {
    throw new Error(`hole: tip '${tip}' is not flat or drill_point`)
  }
  const pointed = tip === 'drill_point' && depthMode !== 'through_all'
  if (pointed && (!Number.isFinite(tipAngle) || tipAngle <= 0 || tipAngle >= 180)) {
    throw new Error(`hole: the drill point angle ${tipAngle} must be between 0 and 180 degrees`)
  }

  const radius = diameter / 2.0
  const cbRadius = cbDiameter / 2.0

  const plane = globalRepo.elements.get('_pt_' + sketchId) as PlaneLike | undefined
  if (plane === undefined) {
    const primaryRow = featuresById[sketchId]
    const sketchAt = featureOrder.indexOf(sketchId)
    const selfAt = featureOrder.indexOf(featureId)
    if (primaryRow?.kind === 'sketch' && sketchAt >= 0 && selfAt >= 0 && sketchAt > selfAt) {
      throw new Error(
        `hole: ${sketchDisplayName(sketchId, rows)} is defined below this hole; move it above this feature`,
      )
    }
    throw new Error(
      `hole: ${sketchDisplayName(sketchId, rows)} has no plane transform registered`,
    )
  }
  const origin = plane.origin
  const xAxis = plane.x_axis
  const yAxis = plane.y_axis
  const normal = plane.normal
  const axis: Vec3 = (direction === 'normal' ? normal : normal.map((n) => -n)) as Vec3

  // An authored target is settled before the sketch content, so a bad target
  // is reported as such even when the sketch is also unusable (the guard order
  // the editor and the scripts rely on). A default target needs the sites, so
  // that path waits for them below.
  let targetPart: PartSolid | null = null
  if (targetRef) {
    targetPart = resolvePart(targetRef, targetStore)
    if (targetPart.shape === null) throw new Error(`hole: target part '${targetPart.id}' has no shape`)
  } else if (Object.keys(targetStore).length === 0) {
    throw new Error('hole: no parts in body_store and no target specified')
  }

  const sketchFeature = featuresById[sketchId] ?? {}
  const naming: SketchNaming = { sketch: sketchFeature, features: rows }
  const entities = (sketchFeature.entities as Dict[]) ?? []
  const entrySites = locations.map((location) => resolveLocationSites(location, entities, sketchId, naming))
  const siteDisplay = new Map<string, string>()
  for (const group of entrySites) {
    for (const site of group) siteDisplay.set(site.key, siteDisplayName(site, sketchFeature))
  }
  // One display name per drill site, shared by every note below: the cut loop's
  // thread and side lists, the swallowed-site notes and the merge list.
  const siteName = (eid: string): string => siteDisplay.get(eid) ?? 'a drill site'

  // Resolve each entry's sites to their solved positions and dedupe across
  // entries by position: two picks on one corner drill once, while two point
  // entities inside one whole-sketch pick stay distinct (the swallowed-site
  // warning still names the duplicate). A site whose geometry is missing is
  // kept so the skipped-site accounting counts it.
  const resolvedSites: Array<{ site: SketchSite; xy: number[] | null }> = []
  const occupied: Array<[number, number]> = []
  for (const group of entrySites) {
    const accepted: Array<[number, number]> = []
    for (const site of group) {
      const position = drillSite(globalRepo, sketchId, site)
      if (position !== null) {
        const [x, y] = position.xy
        if (occupied.some(([px, py]) => Math.hypot(px - x, py - y) <= TOL_LENGTH_SLACK)) continue
        accepted.push([x, y])
      }
      resolvedSites.push({ site, xy: position === null ? null : position.xy })
    }
    occupied.push(...accepted)
  }

  // Each site's position and mouth geometry, settled before any cut so the
  // drill side can be resolved across all of them first. Settled before the
  // target too: a hole with no authored target drills into the body its sites
  // sit on, so the sites must exist before that body is chosen.
  const sites: Array<{
    eid: string; entityId: string; sub: string | null; radius: number; center3d: Vec3; countersinkDepth: number; tipHeight: number
  }> = []
  let skippedCount = 0
  const skippedEntityIds: string[] = []
  // Bores that overlap in the sketch merge into one cut without a word (kcl
  // bracket F3); the pairs are named in the result's warning instead. A site
  // whose own disc lies inside an earlier site's bore leaves no material to
  // remove, which the per-site cut below turns into a swallowed-site warning
  // rather than a miss; the overlaps are kept per site so it can tell the two
  // apart and name the site that already did the work.
  const siteDiscs: Array<{ id: string; xy: [number, number]; radius: number }> = []
  const siteOverlaps = new Map<string, Array<{ earlier: string; coincident: boolean }>>()
  for (const { site: resolvedSite, xy } of resolvedSites) {
    const eid = resolvedSite.key
    if (xy === null) {
      skippedCount++
      skippedEntityIds.push(eid)
      continue
    }
    const [x2d, y2d] = xy
    const overlaps: Array<{ earlier: string; coincident: boolean }> = []
    for (const earlier of siteDiscs) {
      const distance = Math.hypot(earlier.xy[0] - x2d, earlier.xy[1] - y2d)
      if (distance < earlier.radius + radius - TOL_LENGTH_SLACK) {
        overlaps.push({ earlier: earlier.id, coincident: distance < TOL_LENGTH_SLACK })
      }
    }
    if (overlaps.length > 0) siteOverlaps.set(eid, overlaps)
    siteDiscs.push({ id: eid, xy: [x2d, y2d], radius })
    const center3d: Vec3 = [
      origin[0] + x2d * xAxis[0] + y2d * yAxis[0],
      origin[1] + x2d * xAxis[1] + y2d * yAxis[1],
      origin[2] + x2d * xAxis[2] + y2d * yAxis[2],
    ]

    // Every site drills at the feature `diameter`; a point carries no size of
    // its own.
    if (style !== 'simple' && cbRadius <= radius) {
      throw new Error(
        `hole: the ${style} mouth diameter ${cbDiameter} must be larger than the bore diameter ${radius * 2}`,
      )
    }
    let countersinkDepth = 0
    if (style === 'countersink') {
      // The cone runs from the wide mouth radius down to the bore radius; the
      // included angle fixes how deep that transition sits.
      countersinkDepth = (cbRadius - radius) / Math.tan((csAngle * Math.PI) / 360.0)
      if (!Number.isFinite(countersinkDepth) || countersinkDepth <= 0) {
        throw new Error(`hole: the countersink angle ${csAngle} gives no countersink depth`)
      }
      if (depthMode !== 'through_all' && countersinkDepth >= depth) {
        throw new Error(
          `hole: the countersink depth ${countersinkDepth.toFixed(4)} must be less than the blind hole depth ${depth}`,
        )
      }
    }
    // A drill point's height follows the bore, which is the feature diameter.
    const tipHeight = pointed ? radius / Math.tan((tipAngle * Math.PI) / 360.0) : 0
    sites.push({
      eid,
      entityId: resolvedSite.entityId,
      sub: resolvedSite.sub,
      radius,
      center3d,
      countersinkDepth,
      tipHeight,
    })
  }

  // The body the sites drill: the authored target settled above, or the body
  // they sit on.
  if (targetPart === null) {
    const ids = Object.keys(targetStore)
    targetPart = defaultTargetPart(oc, scope, table, targetStore, sites) ?? targetStore[ids[0]]
  }
  if (targetPart.shape === null) throw new Error(`hole: target part '${targetPart.id}' has no shape`)

  let currentShape = table.get<OccShape>(targetPart.shape)
  // The body's names, carried through every drill cut by its face history.
  // Read at the first cut: a hole that places nothing never touches the shape.
  let names: ShapeNames | null = null

  // The drill state the hole's own solve recorded. A tool build must read it
  // rather than the body: the hole's own cut already removed the material a
  // side probe looks for, so `resolveDrillSide` would read `none` and fall back
  // to `normal`, flipping a voted `reverse`. The record also freezes the
  // through span and the cut sites, so a later feature that moves or removes
  // the bore cannot change the tool.
  const drillRecord = toolOnly
    ? (globalRepo.elements.get(holeDrillKey(featureId)) as HoleDrillRecord | undefined)
    : undefined

  let throughMargin = 0.0
  // How far a through-all bore runs inside the body, for the thread display.
  let throughSpan = 0.0
  // The body's edge-sampled AABB, kept for a widened mouth's air-side reach.
  let throughFrame: { center: Vec3; half: Vec3 } | null = null
  if (depthMode === 'through_all' && drillRecord === undefined) {
    const { span, frame } = partSpanAlong(oc, scope, currentShape, axis)
    // A hair past the far face so the bore clears it rather than ending on it.
    throughMargin = span * 1e-3 + 1e-6
    throughSpan = span
    throughFrame = frame
  }

  // The one side every site drills. A blind hole and an authored `reverse` keep
  // the authored axis. `normal` is also what every hole stored before this rule
  // says, including the face-sketch through holes that relied on the probe to
  // find the material, so a through hole under `normal` probes and votes.
  // An authored `reverse` still probes, but only to know where the material
  // behind each site's plane is (see materialBehind below), never to vote.
  let side: DrillSide = direction === 'reverse' ? 'reverse' : 'normal'
  let otherSideSites: string[] = []
  let probes: Array<{ eid: string; probe: SideProbe }> = []
  let drillAxis: Vec3
  if (drillRecord !== undefined) {
    drillAxis = drillRecord.axis
    side = drillAxis[0] * normal[0] + drillAxis[1] * normal[1] + drillAxis[2] * normal[2] >= 0
      ? 'normal'
      : 'reverse'
  } else {
    if (depthMode === 'through_all' && throughFrame !== null) {
      const frame = throughFrame
      probes = sites.map((s) => ({
        eid: s.eid,
        probe: probeSide(oc, scope, currentShape, frame, s.center3d, normal as Vec3, s.radius,
          style === 'counterbore' ? cbDepth : s.countersinkDepth),
      }))
      if (direction !== 'reverse') {
        const resolved = resolveDrillSide(probes)
        side = resolved.side
        otherSideSites = resolved.otherSide
      }
    }
    drillAxis = (side === 'normal' ? normal : normal.map((n) => -n)) as Vec3
  }
  // Whether a site's plane has material on the side the hole does not drill.
  // Such a bore must start exactly on the plane so the material behind stays
  // whole. Every other through bore starts a hair behind its entry: a cutter
  // whose start disc only touches the body (a radial bore on a cylinder's
  // tangent plane) leaves a sliver at the contact uncut.
  const materialBehind = (i: number): boolean => {
    const probe = probes[i]?.probe
    return probe === 'both' || (probe !== undefined && probe !== 'none' && probe !== side)
  }

  // Where one site's cutter starts and how long it runs. The real cut and the
  // pattern's tool build read the same placement, so a copy is the shape the
  // source actually cut with.
  const placeSite = (i: number): { airGap: number; overhang: number; start3d: Vec3; h: number } => {
    const center3d = sites[i].center3d
    // A through hole drills one way: from the sketch plane (backed off across
    // the air gap, plus a hair, when nothing lies behind it) to past the far
    // face. Material behind the plane is never cut, which is what "through all"
    // reads as, even where something sits on the plane's other side.
    const airGap = depthMode === 'through_all' && throughFrame !== null
      ? airGapAlong(throughFrame, center3d, drillAxis)
      : 0
    const overhang = depthMode === 'through_all' && !materialBehind(i) ? airGap + throughMargin : 0
    if (depthMode === 'through_all') {
      // The bore starts at the step rather than protruding above the widened
      // mouth: the fuse would split a protruding wall into the piece above the
      // step and the piece below, and only one can carry the bore role. The
      // overhang counts twice: once to reach back to the mouth and once more
      // because a mouth above the entry face is up to the same distance short
      // of the far face.
      return {
        airGap,
        overhang,
        start3d: backAlong(center3d, drillAxis, overhang),
        h: throughSpan + 2.0 * overhang + throughMargin,
      }
    }
    return { airGap, overhang, start3d: center3d, h: depth }
  }

  // The tapped run one cut site shades, and whether the authored thread_depth
  // clamped at the bore end or stopped above the bore. The real solve reports
  // the two facts as warnings; the pattern's tool build only needs the run.
  const siteThread = (
    eid: string,
    center3d: Vec3,
    airGap: number,
    countersinkDepth: number,
    radius: number,
  ): { run: ThreadSiteData | null; boreLength: number; clamped: boolean; untapped: boolean } => {
    // An unthreaded hole has no tapped run; the placement facts are only read
    // by the thread warnings.
    if (thread === null) return { run: null, boreLength: 0, clamped: false, untapped: false }
    // The bore the cosmetic thread (if any) is displayed on: the through
    // portion below the widened mouth, never the counterbore wall or the cone.
    const threadOffset = style === 'counterbore' ? cbDepth : style === 'countersink' ? countersinkDepth : 0
    // A through bore ends at the body's far limit along the drill axis, which a
    // plane inside the body reaches in less than the whole span.
    const boreLength = depthMode === 'through_all' && throughFrame !== null
      ? reachAlong(throughFrame, center3d, drillAxis) - airGap
      : depth
    // Where the tap stops, from the same origin as the bore length (the entry
    // face; the sketch plane for a blind hole): the authored thread_depth, but
    // never past the full-diameter bore, so a drill-point cone stays untapped.
    const tapEnd = threadDepth === null ? boreLength : Math.min(threadDepth, boreLength)
    const threadLength = tapEnd - threadOffset
    // The thread rides the bore below the widened mouth, measured from the
    // entry face, not the sketch plane that may sit above it.
    const threadStart = airGap + threadOffset
    // A through bore's length is the body's bounding-box reach, so a value that
    // runs past the real exit face but inside the box (an L flange further along
    // the axis) clamps silently; the shading itself still stops at the faces,
    // which are all the bore has.
    const clamped = threadDepth !== null && threadDepth > boreLength + TOL_LENGTH_SLACK
    const untapped = thread !== null && threadDepth !== null && !(threadLength > TOL_LENGTH_SLACK)
    if (!(threadLength > TOL_LENGTH_SLACK)) return { run: null, boreLength, clamped, untapped }
    return {
      boreLength,
      clamped,
      untapped,
      run: {
        ...thread,
        center: [
          center3d[0] + drillAxis[0] * threadStart,
          center3d[1] + drillAxis[1] * threadStart,
          center3d[2] + drillAxis[2] * threadStart,
        ],
        axis: [drillAxis[0], drillAxis[1], drillAxis[2]],
        radius,
        length: threadLength,
        // The name cutterNames gave this site's bore face; widened to its
        // split pieces once every site has cut (boreFamily below).
        bore_uuids: [mintFaceUuid(holeFacePath(feature.id as string, `${sketchId}/${eid}`, 'bore'))],
      },
    }
  }

  // Tool mode: hand the pattern leaf the shape this source cut with instead of
  // cutting. A swallowed or missed site contributes nothing, exactly as the
  // real solve leaves it out of the cut; the kept cutters become one tool,
  // compounded, fused where two bores overlap.
  if (toolOnly) {
    const total = resolvedSites.length
    const placed = total - skippedCount
    if (placed === 0) {
      throw new Error(
        `hole: all ${total} drill site(s) in ${sketchDisplayName(sketchId, featureRows(featuresById))} ` +
        'have no solved geometry; nothing to place',
      )
    }
    type KeptCutter = {
      eid: string
      cutter: Cutter
      run: ThreadSiteData | null
      names: ReturnType<typeof cutterNames>
    }
    const kept: KeptCutter[] = []
    if (drillRecord !== undefined) {
      // The hole's own solve recorded exactly which sites cut and how each
      // cutter sat, so the tool is rebuilt from that rather than from a body a
      // later feature may have reshaped.
      for (const site of drillRecord.sites) {
        const through = depthMode === 'through_all'
        const start3d = through ? backAlong(site.center3d, drillAxis, site.overhang) : site.center3d
        const h = through ? drillRecord.throughSpan + 2.0 * site.overhang + drillRecord.throughMargin : depth
        const cutter = buildCutter(
          oc, scope, style, start3d, drillAxis, site.center3d, drillAxis, site.airGap, site.overhang,
          site.radius, h, cbRadius, cbDepth, site.countersinkDepth, site.tipHeight,
        )
        kept.push({
          eid: site.eid,
          cutter,
          names: cutterNames(featureId, sketchId, siteEntityId(site.eid), site.eid, cutter.roles),
          run: site.thread,
        })
      }
    } else {
      // A document with no record yet: the body has already had the hole's own
      // cut, so a probe against it calls every site a miss. Its names are the
      // only witness that a site cut: each site mints its own role UUIDs before
      // the cut, so any role that survives on the body (the bore, or a
      // counterbore's wall when the bore was already open) marks the site as
      // cut; `boreFamily` widens a role to the pieces a later cut may have
      // split it into. A swallowed or missed site leaves no role.
      const present = new Set(readPartNames(oc, scope, currentShape, targetPart).faceNames.values())
      for (let i = 0; i < sites.length; i++) {
        const site = sites[i]
        const place = placeSite(i)
        const cutter = buildCutter(
          oc, scope, style, place.start3d, drillAxis, site.center3d, drillAxis, place.airGap, place.overhang,
          site.radius, place.h, cbRadius, cbDepth, site.countersinkDepth, site.tipHeight,
        )
        const names = cutterNames(featureId, sketchId, site.entityId, site.eid, cutter.roles)
        const cut = [...names.faceNames.values()].some(
          (uuid) => present.has(uuid) || boreFamily(uuid, present).length > 0,
        )
        if (!cut) {
          scope.release(cutter.shape)
          continue
        }
        kept.push({
          eid: site.eid,
          cutter,
          names,
          run: siteThread(site.eid, site.center3d, place.airGap, site.countersinkDepth, site.radius).run,
        })
      }
    }
    const toolThread = kept.map((entry) => entry.run).filter((run): run is ThreadSiteData => run !== null)
    if (kept.length === 0) {
      return { status: 'ok', body_id: '', body_ids: [], hole_count: 0, direction: side, drill_axis: drillAxis }
    }

    // Each cutter's faces were named by the roles its own site minted before
    // any fuse runs, so the fuse carries the names instead of re-minting them
    // to one site.
    const named = kept.map((entry) => ({ shape: entry.cutter.shape, names: entry.names }))
    // A partial overlap between two kept sites is the case a compound cannot
    // express; the real solve merges those bores in sequence, so the tool is
    // one fused solid too. Non-overlapping cutters stay a compound.
    const keptIds = new Set(kept.map((entry) => entry.eid))
    const needsFuse = [...siteOverlaps].some(
      ([eid, overlaps]) => keptIds.has(eid) && overlaps.some((overlap) => keptIds.has(overlap.earlier)),
    )
    let toolShape: OccShape
    const merged = emptyShapeNames()
    if (named.length === 1) {
      toolShape = named[0].shape
      merged.faceNames.assign(named[0].names.faceNames)
      Object.assign(merged.faceAncestry, named[0].names.faceAncestry)
    } else if (!needsFuse) {
      toolShape = compoundOf(oc, scope, named.map((entry) => entry.shape))
      for (const entry of named) {
        merged.faceNames.assign(entry.names.faceNames)
        Object.assign(merged.faceAncestry, entry.names.faceAncestry)
      }
    } else {
      let accShape = named[0].shape
      let accNames: SubShapeMap<string> = named[0].names.faceNames
      let accAncestry = { ...named[0].names.faceAncestry }
      for (let i = 1; i < named.length; i++) {
        const next = named[i]
        const fused = booleanWithDiff(oc, scope, accShape, next.shape, 'fuse')
        const fusedShape = scope.isTracked(fused.shape) ? fused.shape : scope.track(fused.shape)
        // `accNames` is keyed by the current accumulated shape's own faces, so
        // the fuse's history carries each role through to its output face.
        const carried = carryFaceNames(fused.faceOrigin, accNames, next.names.faceNames)
        accAncestry = { ...accAncestry, ...next.names.faceAncestry }
        // The previous accumulation is consumed by the fuse; only the last one
        // is the tool.
        scope.release(accShape)
        accShape = fusedShape
        accNames = carried
      }
      toolShape = accShape
      merged.faceNames = accNames
      merged.faceAncestry = accAncestry
    }
    const partId = 'hole_tool_' + featureId
    const faceUuids = namesToArray(canonicalFaces(oc, scope, toolShape), merged.faceNames)
    if (scope.isTracked(toolShape)) scope.detach(toolShape)
    partStore[partId] = {
      id: partId,
      created_by: featureId,
      modified_by: [],
      shape: table.register(toolShape, featureId),
      sketch_id: sketchId,
      brep_diff: null,
      profile_queries: [],
      face_uuids: faceUuids,
      face_ancestry: merged.faceAncestry,
    }
    const result: HoleResult = {
      status: 'ok',
      body_id: partId,
      body_ids: [partId],
      hole_count: kept.length,
      direction: side,
      drill_axis: drillAxis,
    }
    return { ...result, ...threadResult(toolThread) }
  }

  // The tapped bores the viewport shades: one entry per site that actually cut,
  // so a thread never shows where the hole removed nothing.
  const threadSites: ThreadSiteData[] = []
  // Sites whose thread_depth overran the bore (clamped) or stopped inside the
  // widened mouth (no tapped run), named in the warning.
  const threadClamped: string[] = []
  const threadUntapped: string[] = []
  // This hole's own cuts only, like boolean and partOps. Seeding with the body's
  // previous diff credited the last modifier's surviving elements to the hole in a
  // full build, while a build restored past that modifier has no diff to seed with.
  let accumulatedDiff: BrepDiff | null = null
  const missedSites: string[] = []
  // Sites whose cut removed no material, and the earlier sites of this hole
  // whose bores already cover them. Reported as a warning with a remedy, never
  // as a miss: the hole itself is right.
  const swallowedSites: Array<{ eid: string; coincident: boolean; earlier: string[] }> = []
  // The sites whose cut did remove material, in drill order. A swallowed site
  // needs one of these among the sites it overlaps: nothing else explains the
  // empty probe.
  const cutSites = new Set<string>()
  // The sites that cut, with the exact placement and tapped run, for the
  // pattern leaf's later tool build.
  const drillRecordSites: HoleDrillRecord['sites'] = []
  const tappedBefore = new Set(threadSitesOfPart(globalRepo, targetPart).flatMap((site) => site.bore_uuids))
  let cutAny = false
  // Set when a missed blind site would cut with the opposite direction, so the
  // all-missed warning can point at `direction` instead of only reporting.
  let oppositeCuts = false

  for (let i = 0; i < sites.length; i++) {
    const site = sites[i]
    const { eid, entityId, center3d, countersinkDepth, tipHeight } = site

    const place = placeSite(i)
    const { airGap, overhang, start3d, h } = place

    const cutter = buildCutter(
      oc, scope, style, start3d, drillAxis, center3d, drillAxis, airGap, overhang,
      site.radius, h, cbRadius, cbDepth, countersinkDepth, tipHeight,
    )
    const cyl = cutter.shape
    const hitProbe = intersects(oc, currentShape, cyl)
    if (!hitProbe.hit) {
      // The cutter does not reach the body: a drill site that removes nothing.
      // Skipping the cut keeps it out of accumulatedDiff, so the body's stored
      // diff never gains a "whole tool deleted" entry for a miss.
      scope.release(cyl)
      const overlaps = siteOverlaps.get(eid) ?? []
      const cutOverlaps = overlaps.filter((o) => cutSites.has(o.earlier))
      if (cutOverlaps.length > 0) {
        // An earlier site of this hole already cut this spot away, so the empty
        // probe is not a placement problem: the cutter lies inside that bore.
        // A coincident twin is the common authoring slip and names the one site
        // to keep; an off-centre site needs several earlier bores to cover it.
        const twins = cutOverlaps.filter((o) => o.coincident)
        swallowedSites.push({
          eid,
          coincident: twins.length > 0,
          earlier: twins.length > 0 ? [twins[0].earlier] : cutOverlaps.map((o) => o.earlier),
        })
        // The direction is not the problem, so the opposite-side probe would
        // only answer a question nobody asked.
        continue
      }
      // A hole on a face sketch commonly points out of the body. When the side
      // is the author's (a blind hole, or a through hole set to reverse), probe
      // the other way so the all-missed warning can name the one-field fix; a
      // site that misses both ways is a placement problem, not a direction one,
      // and keeps the plain miss text. A voted side already looked both ways.
      const authoredSide = depthMode !== 'through_all' || direction === 'reverse'
      if (authoredSide && !oppositeCuts) {
        const away = drillAxis.map((n) => -n) as Vec3
        const reach = depthMode === 'through_all' && throughFrame !== null
          ? reachAlong(throughFrame, center3d, away) + throughMargin
          : depth
        oppositeCuts = cutterReaches(
          oc, scope, currentShape, style, center3d, away, site.radius, reach,
          cbRadius, cbDepth, countersinkDepth, tipHeight,
        )
      }
      missedSites.push(eid)
      continue
    }
    names ??= readPartNames(oc, scope, currentShape, targetPart)
    const res = timePhase('hole.cut', () => booleanWithDiff(oc, scope, currentShape, cyl, 'cut', {
      unifyFaces: !targetPart.imported,
      precision: targetPart.precision ?? null,
      ...(hitProbe.shared !== null && { knownShared: [hitProbe.shared] }),
    }))
    // A drilled face keeps its own name, and the cutter's faces carry theirs from
    // the drill site onto the bore and floor they leave behind. The cutter is
    // dropped after the cut and reaches this one body, so nothing else holds its
    // uuids and they carry verbatim (no toolUuidScope).
    const tool = cutterNames(feature.id as string, sketchId, entityId, eid, cutter.roles)
    names = transferBooleanNames(oc, scope, {
      partShape: res.shape,
      faceOrigin: res.faceOrigin,
      targetFaceNames: names.faceNames,
      targetFaceAncestry: names.faceAncestry,
      targetCapAncestry: names.capAncestry,
      targetFaceOwner: names.faceOwner,
      targetEdgeOwner: names.edgeOwner,
      toolFaceNames: tool.faceNames,
      toolFaceAncestry: tool.faceAncestry,
      toolCapAncestry: tool.capAncestry,
      // The cutter is this hole's own tool: its wall, floor and mouth belong to
      // the hole. Without it a bore that opens into a face an earlier feature
      // owns takes that face's owner on the breakout edge, because the tool
      // face has no owner to be preferred over it.
      toolCreatedBy: feature.id as string,
      toolUuidScope: null,
    })
    scope.release(cyl)
    // Only a previous cut's own result is this solve's to free; until the first
    // cut, currentShape is the target body's stored shape.
    if (cutAny) scope.release(currentShape)
    currentShape = scope.track(res.shape)
    // Accumulate per-cut diffs so all rims survive, not just the last.
    accumulatedDiff = mergeBrepDiff(accumulatedDiff, res.diff)
    cutAny = true
    cutSites.add(eid)
    const tapped = siteThread(eid, center3d, airGap, countersinkDepth, site.radius)
    if (tapped.clamped) threadClamped.push(`${siteName(eid)} (${roundForMessage(tapped.boreLength)})`)
    if (tapped.run !== null) threadSites.push(tapped.run)
    else if (tapped.untapped) threadUntapped.push(siteName(eid))
    // The pattern's tool build reads this instead of the drilled body. The run
    // is a copy: the result's own is widened to the split pieces below, while the
    // tool's bore is whole and a repeat names its copies after that.
    drillRecordSites.push({
      eid, radius: site.radius, center3d, countersinkDepth, tipHeight, airGap, overhang,
      thread: tapped.run === null ? null : { ...tapped.run },
    })
    // A bore drilled down an existing one of its size becomes part of that wall,
    // which keeps its own name: the thread is then on that face. A wall that is
    // already tapped keeps the thread it has.
    if (tapped.run !== null) {
      const [bore] = tapped.run.bore_uuids
      const wall = res.faceOrigin.find((o) => o.folded?.some((face) => tool.faceNames.get(face) === bore))
      const wallUuid = wall === undefined ? undefined : names.faceNames.get(wall.output)
      if (wallUuid !== undefined && !tappedBefore.has(wallUuid)) tapped.run.bore_uuids = [wallUuid]
    }
  }

  const total = resolvedSites.length
  const placed = total - skippedCount
  if (placed === 0) {
    // Fail before any bookkeeping. This branch deliberately skips the brep_diff
    // update, so pushing modified_by first would make ancestry re-read the
    // stale diff and pin the PREVIOUS op's sub-shapes on this failed feature.
    throw new Error(
      `hole: all ${total} drill site(s) in ${sketchDisplayName(sketchId, featureRows(featuresById))} ` +
      'have no solved geometry; nothing to place',
    )
  }
  // The hole's own solved state, for a pattern that comes after it. Plain data,
  // so it rides the repository snapshot through every checkpoint.
  globalRepo.register(holeDrillKey(featureId), {
    axis: drillAxis,
    throughSpan,
    throughMargin,
    sites: drillRecordSites,
  } satisfies HoleDrillRecord)

  // A bore that crosses a gap (a slot, the inside of a U channel) or is cut by
  // a later site of this hole leaves several faces, and the boolean names each
  // piece as a split child of the bore rather than the bore itself. The
  // viewport shades by uuid, so each site reports its whole family as it
  // stands on the final shape.
  if (names !== null) {
    const present = new Set(names.faceNames.values())
    for (const site of threadSites) site.bore_uuids = boreFamily(site.bore_uuids[0], present)
  }

  let partIds = [targetPart.id]
  if (cutAny) {
    // A hole is a cut, so it can sever the body: a through-hole wider than the
    // web between two features leaves two disconnected solids.
    partIds = resplitPart(oc, scope, table, partStore, targetPart, currentShape, feature.id as string, names ?? {})
    if (partIds.length === 0) {
      // The cut ate the whole body: resplitBody deleted it from the store.
      // Report the deletion with body_id still naming the consumed body (that
      // is what the feature row points at) and body_ids: [] for "nothing
      // survives".
      return {
        status: 'ok',
        body_id: targetPart.id,
        body_ids: [],
        // "removed material" matches the docstring: sites that cut minus those
        // that missed or were swallowed and therefore removed nothing.
        hole_count: placed - missedSites.length - swallowedSites.length,
        direction: side,
        solver_warning: `hole: the cut removed all of part '${targetPart.id}'; the part was deleted`,
      }
    }
    targetPart.brep_diff = accumulatedDiff
    targetPart.modified_by.push(feature.id as string)
  }

  const result: HoleResult = {
    status: skippedCount > 0 || (missedSites.length > 0 && missedSites.length < placed) ? 'partial' : 'ok',
    body_id: partIds[0],
    body_ids: partIds,
    hole_count: placed - missedSites.length - swallowedSites.length,
    direction: side,
    ...threadResult(threadSites),
  }
  // Both messages are facts about this solve: the skipped sites were never
  // placed and the missed ones were placed but removed nothing. Reporting one
  // of them must not hide the other. The `partial_skip` prefix stays first
  // because its wording is pinned by the frozen parity snapshot.
  const partialReasons: string[] = []
  if (skippedCount > 0) {
    partialReasons.push(
      `hole: ${skippedCount}/${total} point(s) skipped, no XY data for: `
      + `${skippedEntityIds.map(siteName).join(', ')}`,
    )
  }
  if (missedSites.length > 0 && missedSites.length < placed) {
    // Some sites cut, some removed nothing: name the misses so the user knows
    // which picks to move. The part stays an id: parts have no display names.
    partialReasons.push(
      `hole: ${missedSites.length}/${placed} drill site(s) did not intersect part '${targetPart.id}': `
      + `${missedSites.map(siteName).join(', ')}`,
    )
  }
  if (partialReasons.length > 0) result.exception = partialReasons.join('; ')
  if (placed > 0 && missedSites.length === placed) {
    // Every site had geometry but none removed material. The body is unchanged;
    // ok with this warning beats the old silent ok with hole_count: N.
    const authored = direction === 'normal' ? 'normal' : 'reverse'
    const other = authored === 'normal' ? 'reverse' : 'normal'
    result.solver_warning = oppositeCuts
      ? `hole: direction: ${authored} cuts nothing in part '${targetPart.id}' at every drill site; direction: ${other} drills into it`
      : `hole: none of the ${placed} drill site(s) intersect part '${targetPart.id}'; nothing was removed`
  } else if (otherSideSites.length > 0) {
    // The hole removed material, but these sites left material on the other
    // side of the plane. Naming them is the only cue, since the volume looks
    // plausible either way. One through hole drills one side; `reverse` is the
    // authored side that silences this.
    const fix = side === 'normal' ? 'set direction: reverse to drill the other way' : 'set direction: reverse to keep it'
    const sideSites = otherSideSites.map(siteName)
    result.solver_warning =
      `hole: ${sideSites.join(', ')} ${sideSites.length === 1 ? 'has' : 'have'} material on the other side; ` +
      `drilled ${side} at all sites (a through hole drills one side), ${fix}`
  }
  // A body whose sketch solve missed the merge ceiling by more than the ceiling
  // keeps its near-coplanar faces separate whatever this cut does; say so once,
  // beside the site warnings.
  const ceiling = cutAny && targetPart.precision ? precisionCeilingWarning(targetPart.precision) : null
  if (ceiling !== null) {
    result.solver_warning = result.solver_warning === undefined
      ? ceiling
      : `${result.solver_warning}; ${ceiling}`
  }
  // A swallowed site is a warning with a remedy, never a miss: the hole's cut
  // is right, the author only placed one site too many. The note replaces the
  // generic overlap pair for the same sites so the author reads one fact and
  // one fix, not two messages saying different things.
  const swallowedIds = new Set(swallowedSites.map((site) => site.eid))
  for (const site of swallowedSites) {
    const twin = site.earlier[0]
    const here = siteName(site.eid)
    let note: string
    if (site.coincident) {
      // The parenthesis names the projection a twin duplicates, which is the
      // case the old recipe produced: the projected origin IS the drill site.
      const source = projectionSourceOf(sketchFeature, siteEntityId(twin))
      note = `hole: ${here} sits on ${siteName(twin)} and drills nothing; ` +
        `one point per hole is enough, delete ${here}` +
        (source === null ? '' : ` (${siteName(twin)} is projected from ${projectionSourceName(source, sketchFeature, featuresById)})`)
    } else {
      note = `hole: ${here} lies inside the bores of ${site.earlier.map(siteName).join(', ')} ` +
        `and drills nothing; move or delete ${here}`
    }
    result.solver_warning = result.solver_warning === undefined ? note : `${result.solver_warning}; ${note}`
  }
  // A pair whose later site was swallowed is already explained above; only the
  // pairs that both cut merge into one bore.
  const mergedPairs: string[] = []
  for (const [later, overlaps] of siteOverlaps) {
    if (swallowedIds.has(later)) continue
    for (const overlap of overlaps) {
      if (swallowedIds.has(overlap.earlier)) continue
      mergedPairs.push(`sites ${siteName(overlap.earlier)}, ${siteName(later)}`)
    }
  }
  if (mergedPairs.length > 0) {
    const note = `hole: drill sites overlap and merge into one cut: ${mergedPairs.join('; ')}`
    result.solver_warning = result.solver_warning === undefined ? note : `${result.solver_warning}; ${note}`
  }
  // A cosmetic overrun is a warning, not a failure: the cut itself is right,
  // and a thread note must not red the feature.
  const threadNotes: string[] = []
  const boreRange = thread === null ? null : boreRangeNote(thread, diameter, solveContext?.hostLengthUnit ?? 'mm')
  if (boreRange !== null) threadNotes.push(boreRange)
  if (threadClamped.length > 0) {
    threadNotes.push(
      `hole: thread_depth ${threadDepth} exceeds the bore at sites ${threadClamped.join(', ')} (bore length in parentheses); ` +
      'the thread stops at the bore end',
    )
  }
  if (threadUntapped.length > 0) {
    threadNotes.push(
      `hole: thread_depth ${threadDepth} ends above the bore ${style === 'simple' ? 'start' : `(inside the ${style})`} ` +
      `at sites ${threadUntapped.join(', ')}; no thread is tapped there`,
    )
  }
  for (const note of threadNotes) {
    result.solver_warning = result.solver_warning === undefined ? note : `${result.solver_warning}; ${note}`
  }
  return result
}
