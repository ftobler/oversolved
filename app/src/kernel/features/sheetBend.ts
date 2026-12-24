// The sheet bend leaf: split a tracked panel along a sketch line, revolve the
// bend zone about the fixed side's tangent line, rotate the moving side onto
// the bend's far tangent, and fuse the three pieces back into one body. The
// transaction recognizes the result and keeps the flat pattern.

import type { DisposeScope } from '../occ/disposeScope'
import type { HandleTable } from '../occ/handleTable'
import type { OccModule, OccShape, OccSubShape } from '../occ/occTypes'
import type { Repository } from '../query'
import type { PartSolid } from '../types3d'
import type { LeafResult } from '../sheet/sheetTransaction'
import type { TrackedSheet } from '../sheet/sheetFeature'
import type { Vec2, Vec3 } from '../sheet/sheetTypes'
import { canonicalFaces, readPartNames } from '../occ/partNames'
import { faceCentroid } from '../occ/primitives'
import { booleanWithDiff, booleanWithDiffMany } from '../occ/booleans'
import { makeHalfSpaceBox } from '../occ/halfSpace'
import { SubShapeMap } from '../occ/subshapeIdentity'
import { makeRotationTrsf, makeTranslationTrsf } from '../occ/transforms'
import { rekeyNamesForTransformedPart, transformCopyWithMapping } from '../occ/transformLineage'
import { mintFaceUuid, sheetFacePath, sheetSplitFacePath } from '../constructionName'
import { copiedCapSides } from '../capSideTags'
import { transferBooleanNames } from './booleanLineage'
import { resplitPart } from './partSplit'
import { carryThreadSites, threadResult, threadSitesOfPart } from './threadCarry'
import { parseSketchLocationRef, entityKindPhrase } from './shared/partRef'
import { sketchToWorld2d, type PlaneLike } from './shared/planes'
import { requireTracked, sheetParams } from '../sheet/sheetFeature'
import {
  add,
  sub,
  scale,
  dot,
  cross,
  length,
  unit,
  mid,
  rectangle,
  revolveBendProfile,
  bendTangentDirs,
  nameSheetPiece,
} from '../sheet/bendRevolve'
import {
  toFlatPoint,
  sampleFlatLoop,
  polygonArea,
  pointInPolygon,
  pointOnPolygonBoundary,
  polygonsOverlap,
  clipLineToPolygon,
  stripPolygon,
  lerp2,
  sub2,
  unit2,
  dist2,
  dot2,
  scale2,
} from '../sheet/sheetBend'
import { NeedsPickError } from '../errors'

type Dict = Record<string, unknown>

function optionalNumber(params: Dict, field: string): number | undefined {
  const value = params[field]
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Sheet bend: ${field.replace(/_/g, ' ')} must be a number`)
  }
  return value
}

interface ResolvedLine {
  sketchId: string
  entityId: string
  key: string
  p0: Vec3
  p1: Vec3
}

function resolveLinePick(
  lineRef: string,
  globalRepo: Repository,
  featuresById: Record<string, Dict>,
): ResolvedLine {
  const sketches = new Map<string, Dict>()
  for (const [id, feature] of Object.entries(featuresById)) {
    if (feature.kind === 'sketch') sketches.set(id, feature)
  }
  const sketchIds = new Set(sketches.keys())
  const picked = parseSketchLocationRef(lineRef, sketchIds)
  let sketchId = ''
  let entityId = ''
  if (picked !== null && picked.kind !== 'sketch') {
    sketchId = picked.sketchId
    entityId = picked.entityId
  } else {
    const slash = /^@([^/]+)\/(.+)$/.exec(lineRef)
    if (slash !== null) {
      sketchId = slash[1]
      entityId = slash[2].split('/')[0]
    }
  }
  if (sketchId === '' || entityId === '') {
    throw new Error('Sheet bend: pick a single straight sketch line')
  }
  const sketch = sketches.get(sketchId)
  if (sketch === undefined) throw new Error('Sheet bend: the bend line no longer exists; pick it again')
  const entities = (sketch.entities as Dict[] | undefined) ?? []
  const entity = entities.find((row) => row.id === entityId)
  if (entity === undefined) throw new Error('Sheet bend: the bend line no longer exists; pick it again')
  const kind = String(entity.kind ?? '')
  if (kind !== 'line') {
    throw new Error(`Sheet bend: the bend line must be a straight line, not ${entityKindPhrase(kind) ?? kind}`)
  }
  const record = globalRepo.elements.get(`${sketchId}/${entityId}`) as Dict | undefined
  if (record === undefined || record.kind !== 'line' || !Array.isArray(record.external_params)) {
    throw new Error('Sheet bend: the bend line no longer exists; pick it again')
  }
  const plane = globalRepo.elements.get('_pt_' + sketchId) as PlaneLike | undefined
  if (plane === undefined) throw new Error('Sheet bend: the sketch plane could not be resolved')
  const raw = record.external_params as number[]
  if (raw.length < 4) throw new Error('Sheet bend: the bend line has no geometry')
  const p0 = sketchToWorld2d(raw.slice(0, 2), plane) as Vec3
  const p1 = sketchToWorld2d(raw.slice(2, 4), plane) as Vec3
  if (length(sub(p1, p0)) <= 1e-9) throw new Error('Sheet bend: the bend line has no length')
  return { sketchId, entityId, key: `${sketchId}/${entityId}`, p0, p1 }
}

function faceMapOf(
  oc: OccModule,
  scope: DisposeScope,
  partShape: OccShape,
  part: PartSolid,
): Map<string, OccShape> {
  const out = new Map<string, OccShape>()
  canonicalFaces(oc, scope, partShape).forEach((face, index) => {
    const uuid = part.face_uuids?.[index] ?? null
    if (uuid !== null) out.set(uuid, face as OccShape)
  })
  return out
}

/** A point on the panel's A skin plane. The model panel's `origin` is one of
 *  the group's face origins, not guaranteed to be the A skin, so read an A face
 *  centroid from the body itself. */
function aPlanePoint(
  oc: OccModule,
  scope: DisposeScope,
  panel: TrackedSheet['model']['panels'][number],
  faceByUuid: ReadonlyMap<string, OccShape>,
): Vec3 {
  for (const uuid of panel.a_faces) {
    if (uuid === null) continue
    const face = faceByUuid.get(uuid)
    if (face !== undefined) return faceCentroid(oc, scope, face) as Vec3
  }
  return panel.origin as Vec3
}

function lineInPanelSkin(
  line: ResolvedLine,
  panel: TrackedSheet['model']['panels'][number],
  model: TrackedSheet['model'],
  aPoint: Vec3,
): boolean {
  const nA = unit(panel.normal as Vec3)
  const lineDir = unit(sub(line.p1, line.p0))
  if (Math.abs(dot(lineDir, nA)) > 1e-3) return false
  const tol = Math.max(model.tolerance * 10, 1e-6)
  const h0 = dot(sub(line.p0, aPoint), nA)
  const h1 = dot(sub(line.p1, aPoint), nA)
  const onA = Math.abs(h0) <= tol && Math.abs(h1) <= tol
  const onB = Math.abs(h0 + model.thickness) <= tol && Math.abs(h1 + model.thickness) <= tol
  return onA || onB
}

function samePolygon(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  if (a.length !== b.length) return false
  const areaA = Math.abs(polygonArea(a))
  const areaB = Math.abs(polygonArea(b))
  if (Math.abs(areaA - areaB) > 1e-5 * Math.max(1, areaA, areaB)) return false
  for (const axis of [0, 1] as const) {
    const minA = a.reduce((m, p) => Math.min(m, p[axis]), Infinity)
    const maxA = a.reduce((m, p) => Math.max(m, p[axis]), -Infinity)
    const minB = b.reduce((m, p) => Math.min(m, p[axis]), Infinity)
    const maxB = b.reduce((m, p) => Math.max(m, p[axis]), -Infinity)
    if (Math.abs(minA - minB) > 1e-5 || Math.abs(maxA - maxB) > 1e-5) return false
  }
  return true
}

function shortPanelMessage(position: string, ba: number): string {
  if (position === 'middle') {
    return `Sheet bend: the bend needs ${(ba / 2).toFixed(1)} mm on each side of the line`
  }
  if (position === 'start') {
    return `Sheet bend: the bend needs ${ba.toFixed(1)} mm on the moving side of the line`
  }
  return `Sheet bend: the bend needs ${ba.toFixed(1)} mm on the fixed side of the line`
}

export function solveSheetBend(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  featuresById: Record<string, Dict> = {},
): LeafResult {
  const featureId = String(feature.id ?? '')
  const params = (feature.sheet_bend ?? {}) as Dict
  const lineRaw = params.line
  if (typeof lineRaw !== 'string' || lineRaw.trim() === '') {
    throw new NeedsPickError('Sheet bend: pick a straight sketch line')
  }
  const line = resolveLinePick(lineRaw, globalRepo, featuresById)
  const angleDeg = optionalNumber(params, 'angle') ?? 90
  if (!(angleDeg > 0 && angleDeg < 180)) {
    throw new Error('Sheet bend: angle must be between 0 and 180 degrees')
  }
  const direction = params.direction === 'down' ? 'down' : 'up'
  const fixedSide = params.fixed_side === 'right' ? 'right' : 'left'
  const linePosition = params.line_position === 'start'
    ? 'start'
    : params.line_position === 'end' ? 'end' : 'middle'

  const tracked = Object.values(partStore).filter((part) => part.sheet !== undefined)
  if (tracked.length === 0) throw new Error('Sheet bend: convert the body to sheet metal first')
  let match: { part: PartSolid; sheet: TrackedSheet; panelIndex: number; aPoint: Vec3 } | null = null
  for (const part of tracked) {
    const sheet = requireTracked(part, 'Sheet bend')
    if (part.shape === null) continue
    const partShape = table.get<OccShape>(part.shape)
    const faceByUuid = faceMapOf(oc, scope, partShape, part)
    for (let index = 0; index < sheet.model.panels.length; index++) {
      const panel = sheet.model.panels[index]
      const aPoint = aPlanePoint(oc, scope, panel, faceByUuid)
      if (!lineInPanelSkin(line, panel, sheet.model, aPoint)) continue
      if (match !== null) {
        throw new Error('Sheet bend: the bend line lies on more than one panel')
      }
      match = { part, sheet, panelIndex: index, aPoint }
    }
  }
  if (match === null) throw new Error('Sheet bend: draw the bend line on a flat panel face')
  const { part, sheet, panelIndex, aPoint } = match
  if (part.shape === null) throw new Error('Sheet bend: the body has no shape')
  const model = sheet.model
  const panel = model.panels[panelIndex]
  const shared = sheetParams(sheet, { radius: params.radius })
  const t = shared.t
  const radius = shared.radius
  const k = shared.k
  const angleRad = (angleDeg * Math.PI) / 180
  const ba = angleRad * (radius + k * t)
  const nA = unit(panel.normal as Vec3)
  const tol = Math.max(model.tolerance * 10, 1e-6)

  const p0f = toFlatPoint(panel.to_flat, line.p0)
  const p1f = toFlatPoint(panel.to_flat, line.p1)
  const loops = panel.loops.map(sampleFlatLoop).filter((poly) => poly.length >= 3)
  if (loops.length === 0) throw new Error('Sheet bend: the panel has no flat outline')
  let outerIndex = 0
  let outerArea = -1
  loops.forEach((poly, index) => {
    const area = Math.abs(polygonArea(poly))
    if (area > outerArea) {
      outerArea = area
      outerIndex = index
    }
  })
  const outer = loops[outerIndex]
  const clipped = clipLineToPolygon(p0f, p1f, outer, tol)
  if (clipped === null) {
    throw new Error('Sheet bend: the bend line must cross the panel from edge to edge')
  }
  const flatStart = lerp2(p0f, p1f, clipped.t0)
  const flatEnd = lerp2(p0f, p1f, clipped.t1)
  const clipLength = dist2(flatStart, flatEnd)
  if (!(clipLength > tol)) {
    throw new Error('Sheet bend: the bend line must cross the panel from edge to edge')
  }
  const lineDir2 = unit2(sub2(flatEnd, flatStart))
  const left2: Vec2 = [-lineDir2[1], lineDir2[0]]
  const signFixed = fixedSide === 'left' ? 1 : -1
  const moving2 = scale2(left2, -signFixed)
  const dFix = linePosition === 'start' ? 0 : linePosition === 'middle' ? -ba / 2 : -ba
  const dMov = dFix + ba
  const extent = outer.map((p) => dot2(sub2(p, flatStart), moving2))
  const extentMin = Math.min(...extent)
  const extentMax = Math.max(...extent)
  const needFixed = -dFix
  const needMoving = dMov
  if (-extentMin < needFixed - tol || extentMax < needMoving - tol) {
    throw new Error(shortPanelMessage(linePosition, ba))
  }
  const strip = stripPolygon(outer, flatStart, moving2, dFix, dMov, tol)
  if (strip.length < 3) throw new Error(shortPanelMessage(linePosition, ba))

  const formLoops = model.forms
    .map((form, index) => ({ form, index }))
    .filter(({ form }) => form.panel === panelIndex)
    .map(({ form, index }) => ({ index, poly: sampleFlatLoop(form.footprint) }))
    .filter(({ poly }) => poly.length >= 3)
  for (const { index, poly } of formLoops) {
    if (polygonsOverlap(strip, poly, tol)) {
      throw new Error(`Sheet bend: the bend zone crosses form ${index + 1}; move the line or the form`)
    }
  }
  let holeOrdinal = 0
  for (let index = 0; index < loops.length; index++) {
    if (index === outerIndex) continue
    const poly = loops[index]
    if (formLoops.some(({ poly: formPoly }) => samePolygon(poly, formPoly))) continue
    holeOrdinal++
    if (polygonsOverlap(strip, poly, tol)) {
      throw new Error(`Sheet bend: the bend zone crosses hole ${holeOrdinal}; move the line or the hole`)
    }
  }
  for (let index = 0; index < model.bends.length; index++) {
    const zone = model.bends[index].zone
    const poly: Vec2[] = [zone[0].a, zone[0].b, zone[1].b, zone[1].a]
    if (polygonsOverlap(strip, poly, tol)) {
      throw new Error(`Sheet bend: the bend line runs into bend ${index + 1}`)
    }
  }
  const partShape = table.get<OccShape>(part.shape)
  const faceByUuid = faceMapOf(oc, scope, partShape, part)
  for (let index = 0; index < model.rips.length; index++) {
    for (const uuid of model.rips[index].wall_faces) {
      if (uuid === null) continue
      const face = faceByUuid.get(uuid)
      if (face === undefined) continue
      const flat = toFlatPoint(panel.to_flat, faceCentroid(oc, scope, face) as Vec3)
      if (pointInPolygon(flat, strip) || pointOnPolygonBoundary(flat, strip, tol)) {
        throw new Error(`Sheet bend: the bend zone crosses rip ${index + 1}; move the line or the rip`)
      }
    }
  }

  const Lworld = unit(sub(line.p1, line.p0))
  const Sworld = cross(nA, Lworld)
  const movingWorld = scale(Sworld, -signFixed)
  const projectToA = (p: Vec3): Vec3 => sub(p, scale(nA, dot(sub(p, aPoint), nA)))
  const clipStartA = projectToA(add(line.p0, scale(sub(line.p1, line.p0), clipped.t0)))
  const clipEndA = projectToA(add(line.p0, scale(sub(line.p1, line.p0), clipped.t1)))
  const clipMidA = mid(clipStartA, clipEndA)
  const qFixA = add(clipStartA, scale(movingWorld, dFix))
  const qMovA = add(clipStartA, scale(movingWorld, dMov))
  const up = direction === 'up'
  const sweepSign = up ? -signFixed : signFixed
  const axisDir = scale(Lworld, sweepSign)
  const axisOrigin = up
    ? add(qFixA, scale(nA, radius))
    : sub(qFixA, scale(nA, radius + t))
  const a0 = qFixA
  const a1 = add(qFixA, scale(Lworld, clipLength))
  const b0 = sub(a0, scale(nA, t))
  const b1 = sub(a1, scale(nA, t))
  let corners: Vec3[] = [a0, a1, b1, b0]
  const profileNormal = cross(sub(a1, a0), sub(b1, a1))
  if (dot(profileNormal, movingWorld) < 0) corners = [a1, a0, b0, b1]
  const sideFace = rectangle(oc, scope, corners)
  const bendShape = scope.track(
    revolveBendProfile(oc, scope, sideFace, axisOrigin, axisDir, angleRad, 'Sheet bend'),
  )
  const fixedMidA = add(qFixA, scale(Lworld, clipLength / 2))
  const { tangentStart, tangentEnd } = bendTangentDirs(axisOrigin, axisDir, fixedMidA, angleRad)
  const bendNames = nameSheetPiece(
    oc, scope, bendShape, 'bend', line.key, clipMidA,
    { radius, thickness: t, direction }, featureId,
    axisOrigin, axisDir, tangentStart, tangentEnd, Lworld,
  )

  const originalNames = readPartNames(oc, scope, partShape, part)
  const fixedBox = makeHalfSpaceBox(oc, scope, qFixA, movingWorld, partShape)
  const fixedCut = booleanWithDiff(oc, scope, partShape, fixedBox.shape, 'cut', {
    unifyFaces: false,
    precision: part.precision ?? null,
  })
  scope.track(fixedCut.shape)
  const fixedCapUuid = mintFaceUuid(sheetFacePath(featureId, 'flange_side', `${line.key}|cut|fixed`))
  const fixedToolNames = new SubShapeMap<string>()
  fixedToolNames.set(fixedBox.base as OccSubShape, fixedCapUuid)
  const fixedNames = transferBooleanNames(oc, scope, {
    partShape: fixedCut.shape,
    faceOrigin: fixedCut.faceOrigin,
    targetFaceNames: originalNames.faceNames,
    targetFaceAncestry: originalNames.faceAncestry,
    targetCapAncestry: originalNames.capAncestry,
    targetFaceOwner: originalNames.faceOwner,
    targetEdgeOwner: originalNames.edgeOwner,
    toolFaceNames: fixedToolNames,
    toolFaceAncestry: {},
    toolCapAncestry: {},
    toolFaceOwner: { [fixedCapUuid]: featureId },
    toolCreatedBy: featureId,
    toolUuidScope: null,
  })
  const fixedSourceUuids = new Set<string>()
  for (const origin of fixedCut.faceOrigin) {
    if (origin.fromTool) continue
    const uuid = originalNames.faceNames.get(origin.source as OccSubShape)
    if (uuid !== undefined) fixedSourceUuids.add(uuid)
  }

  const movingBox = makeHalfSpaceBox(oc, scope, qMovA, scale(movingWorld, -1), partShape)
  const movingCut = booleanWithDiff(oc, scope, partShape, movingBox.shape, 'cut', {
    unifyFaces: false,
    precision: part.precision ?? null,
  })
  scope.track(movingCut.shape)
  const movingCapUuid = mintFaceUuid(sheetFacePath(featureId, 'flange_side', `${line.key}|cut|moving`))
  const movedTargetFaceNames = new SubShapeMap<string>()
  const movedTargetFaceAncestry: Record<string, string[]> = {}
  const movedTargetCapAncestry: Record<string, string[]> = {}
  const movedTargetFaceOwner: Record<string, string> = {}
  for (const [shape, uuid] of originalNames.faceNames.entries()) {
    const split = fixedSourceUuids.has(uuid)
    const next = split ? mintFaceUuid(sheetSplitFacePath(uuid, featureId, 'moving')) : uuid
    movedTargetFaceNames.set(shape, next)
    const ancestry = originalNames.faceAncestry[uuid] ?? []
    movedTargetFaceAncestry[next] = split ? copiedCapSides(ancestry, featureId, 'moving') : [...ancestry]
    if (originalNames.capAncestry[uuid] !== undefined) {
      movedTargetCapAncestry[next] = [...originalNames.capAncestry[uuid]]
    }
    const owner = originalNames.faceOwner?.[uuid] ?? part.created_by
    if (owner !== undefined && owner !== '') movedTargetFaceOwner[next] = owner
  }
  const movingToolNames = new SubShapeMap<string>()
  movingToolNames.set(movingBox.base as OccSubShape, movingCapUuid)
  const movingNames = transferBooleanNames(oc, scope, {
    partShape: movingCut.shape,
    faceOrigin: movingCut.faceOrigin,
    targetFaceNames: movedTargetFaceNames,
    targetFaceAncestry: movedTargetFaceAncestry,
    targetCapAncestry: movedTargetCapAncestry,
    targetFaceOwner: movedTargetFaceOwner,
    targetEdgeOwner: originalNames.edgeOwner,
    toolFaceNames: movingToolNames,
    toolFaceAncestry: {},
    toolCapAncestry: {},
    toolFaceOwner: { [movingCapUuid]: featureId },
    toolCreatedBy: featureId,
    toolUuidScope: null,
  })

  const rotation = makeRotationTrsf(oc, scope, axisOrigin, axisDir, angleRad)
  const translation = makeTranslationTrsf(
    oc, scope,
    -ba * movingWorld[0], -ba * movingWorld[1], -ba * movingWorld[2],
  )
  const combined = scope.track(new oc.gp_Trsf_1())
  // gp_Trsf::Multiply composes on the right, so the translation runs first and
  // the rotation carries the moving side about the bend axis.
  combined.Multiply(rotation)
  combined.Multiply(translation)
  const moved = transformCopyWithMapping(oc, scope, movingCut.shape, combined)
  scope.track(moved.shape)
  const movedNames = rekeyNamesForTransformedPart(
    oc, scope, moved.shape, movingCut.shape, movingNames, moved.builder, featureId,
  )

  // The moving side's tapped bores swing with it. One the fixed side has a piece
  // of stays put there and is not restated.
  const movedThreads = carryThreadSites(
    oc, scope,
    threadSitesOfPart(globalRepo, part)
      .filter((site) => !site.bore_uuids.some((uuid) => fixedSourceUuids.has(uuid))),
    combined, (uuid) => uuid,
  )

  const toolFaceNames = new SubShapeMap<string>()
  toolFaceNames.assign(bendNames.faceNames ?? new SubShapeMap<string>())
  toolFaceNames.assign(movedNames.faceNames)
  const toolFaceAncestry: Record<string, string[]> = {
    ...(bendNames.faceAncestry ?? {}),
    ...movedNames.faceAncestry,
  }
  const toolCapAncestry: Record<string, string[]> = {
    ...(bendNames.capAncestry ?? {}),
    ...movedNames.capAncestry,
  }
  const toolFaceOwner: Record<string, string> = {
    ...(bendNames.faceOwner ?? {}),
    ...movedNames.faceOwner,
  }
  const fused = booleanWithDiffMany(oc, scope, fixedCut.shape, [bendShape, moved.shape], 'fuse', {
    unifyFaces: false,
    precision: part.precision ?? null,
  })
  scope.track(fused.shape)
  const finalNames = transferBooleanNames(oc, scope, {
    partShape: fused.shape,
    faceOrigin: fused.faceOrigin,
    targetFaceNames: fixedNames.faceNames,
    targetFaceAncestry: fixedNames.faceAncestry,
    targetCapAncestry: fixedNames.capAncestry,
    targetFaceOwner: fixedNames.faceOwner,
    targetEdgeOwner: fixedNames.edgeOwner,
    toolFaceNames,
    toolFaceAncestry,
    toolCapAncestry,
    toolFaceOwner,
    toolEdgeOwner: movedNames.edgeOwner,
    toolCreatedBy: featureId,
    toolUuidScope: null,
  })
  part.modified_by.push(featureId)
  part.brep_diff = fused.diff
  const ids = resplitPart(
    oc, scope, table, partStore, part, fused.shape, featureId, finalNames, null, part.precision ?? null,
  )
  return {
    status: 'ok',
    body_id: part.id,
    body_ids: ids,
    seedPatch: {},
    label: 'Sheet bend',
    // The form shows this as the deduced radius when its field is empty; with
    // an authored override it is the radius this build actually used.
    bend_radius: radius,
    ...threadResult(movedThreads),
  }
}
