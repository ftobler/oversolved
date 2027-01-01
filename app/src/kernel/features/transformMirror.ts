// The transform and mirror leaves. transform composes a scale/rotation/translation (with
// query-driven translation, rotation axis, and scale center) and either replaces its source
// bodies or spawns new ones. Its body pick is a LIST, and the one composed Trsf is applied
// to every picked body equally -- the transform is a property of the feature, not of any
// single body, so the axis, angle, scale centre and offset are resolved once. mirror
// reflects the source across a queried plane and either replaces, merges (union), or spawns
// a new body.

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape } from '../occ/occTypes'
import type { HandleTable } from '../occ/handleTable'
import type { PartSolid } from '../types3d'
import { getPoint3d, type Repository } from '../query'
import { lookupPlaneRecord, resolvePlaneRef } from './shared/planes'
import { resolveAxisQueryStrict } from './shared/directionQuery'
import { resolveDirectionStep } from './shared/directionStep'
import { resolvePart, resolvePartRefList } from './shared/partResolution'
import {
  axisSenseContext, faceIndexCache, resolvePickTarget, type PickTargetContext,
} from './shared/pickTarget'
import { TRANSFORM_SITE_WORDING } from './shared/drillSite'
import { isTransformTranslationKind } from '@/utils/core/transformTranslationKinds'
import type { TransformTranslationKind } from '@/types/cad'
import { makeMirrorTrsf, makeTranslationTrsf, makeRotationTrsf, makeScaleTrsf } from '../occ/transforms'
import { booleanWithDiff, booleanWithHistory } from '../occ/booleans'
import { volumeOf } from '../occ/volume'
import { shapeBndBox } from '../occ/primitives'
import { transformCopyWithMapping, rekeyNamesForTransformedPart, rebuildNamesForTransformedCopy, readSourceFaceRows, type NameMaps } from '../occ/transformLineage'
import { transferBooleanNames } from './booleanLineage'
import { registerSplitParts, resplitPart } from './partSplit'
import { readPartNames } from '../occ/partNames'
import { precisionCeilingWarning } from '../precision'
import { solveFeaturePattern } from './patternFeature'
import { mirrorSubject } from '@/utils/core/mirrorSubject'
import { pickPhrase } from '@/utils/query/pickName'
import { quatFromEulerXyz, quatToAxisAngle } from '@/utils/transform3d'
import { NeedsPickError } from '../errors'
import { arrayInstancePath, mintCopyUuid } from '../constructionName'
import { carryMarkSites, FoldedWalls, markedWalls, markResult, markSitesOfPart } from './markCarry'
import { threadName } from '../threadTable'
import type { ThreadDisplayData, ThreadSiteData } from '@/types/cad'

type Dict = Record<string, unknown>

export interface TransformResult {
  [key: string]: unknown
  status: string
  body_id: string
  operation: string
  body_ids?: string[]
  solver_warning?: string
  exception?: string
  // The marked walls this feature copied or moved, where they are now.
  thread?: ThreadDisplayData
}

/** The words the rotation_axis field accepts, shared by the refusal. A cone,
 *  sphere or freeform face has no axis in the shared resolver, and a flat face
 *  is a direction only, so the list names a cylinder face alone. A plane is its
 *  own axis: the normal through the plane's origin. */
const ROTATION_AXIS_PICKS =
  'a straight or circular edge, a cylinder face, a sketch line or circle, '
  + 'or a plane (its normal through its origin)'

/** Solve a transform feature (mirrors `_solve_transform`). */
export function solveTransform(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  featuresById: Record<string, Dict> = {},
): TransformResult {
  const featureId = (feature.id as string) ?? ''
  // Params live in the kind sub-dict only; the solver adapter folds any legacy
  // flat params in before dispatch, so there is nothing to overlay here.
  const cfg = (feature.transform as Dict) ?? {}

  // Every source body is resolved up front, before any shape is touched: a ref
  // that names nothing has to fail the feature outright rather than after half
  // the picks were already moved.
  const partQueries = (cfg.bodies as string[] | undefined) ?? []
  if (partQueries.length === 0) throw new NeedsPickError('transform: no parts picked')
  const sources = resolvePartRefList(partQueries, globalRepo, partStore, 'transform').map((key) => {
    const part = partStore[key]
    // A resolved key is not automatically a live store key: the `?` branch of
    // resolveBodyRefKeys reads the id off the REPO (`body_id` on a face record),
    // which can name a body a later feature has since deleted. Diagnose it here
    // rather than let `body.shape` throw a bare TypeError out of the solve.
    if (part === undefined) {
      throw new Error(`transform: ${pickPhrase('part', key, { featuresById })} no longer exists`)
    }
    if (part.shape === null) {
      throw new Error(`transform: ${pickPhrase('part', key, { featuresById })} has no shape`)
    }
    return { body: part, shape: part.shape }
  })

  let translation = (cfg.translation as number[] | undefined) ?? null
  const trFrom = cfg.translation_from as string | undefined
  const trTo = cfg.translation_to as string | undefined
  const kindRaw = cfg.kind
  const legacyPair = (kindRaw === undefined || kindRaw === null)
    && typeof trFrom === 'string' && trFrom !== ''
    && typeof trTo === 'string' && trTo !== ''
  let kind: TransformTranslationKind
  if (kindRaw === undefined || kindRaw === null) {
    kind = legacyPair ? 'target' : 'manual'
  } else if (isTransformTranslationKind(kindRaw)) {
    kind = kindRaw
  } else {
    throw new Error(
      `transform: kind must be manual, target, direction_distance or directive_length, got ${JSON.stringify(kindRaw)}`,
    )
  }
  const ctx: PickTargetContext = {
    oc, scope, table, globalRepo, partStore, featuresById,
    leaf: 'transform', wording: TRANSFORM_SITE_WORDING, allowWholeSketch: false,
  }
  const sense = axisSenseContext(ctx)
  const indexFor = faceIndexCache(ctx)
  const pointOf = (ref: string, role: 'reference' | 'target', field: string): number[] => {
    if (!ref) return [0, 0, 0]
    const target = resolvePickTarget(ctx, ref, sense, indexFor, role)
    if (target === null) {
      throw new Error(`transform: ${pickPhrase(field, ref, { featuresById })} no longer resolves`)
    }
    return [...target.point]
  }
  if (legacyPair) {
    // Old documents without kind keep the old getPoint3d pair first, so a
    // stored payload that predates the point-site picker does not start
    // refusing; a point-site pick getPoint3d cannot read falls back to the
    // shared point picker.
    const legacyPoint = (ref: string, role: 'reference' | 'target', field: string): number[] => {
      const payload = globalRepo.query(ref, null, partStore) as Dict | null
      if (payload !== null) {
        try {
          return getPoint3d(payload, globalRepo)
        } catch {
          // Not a legacy point payload; read it as a point-site pick below.
        }
      }
      return pointOf(ref, role, field)
    }
    const p0 = legacyPoint(trFrom, 'reference', 'translation from')
    const p1 = legacyPoint(trTo, 'target', 'translation to')
    translation = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]]
  } else if (kind === 'target') {
    const from = pointOf(trFrom ?? '', 'reference', 'translation from')
    const to = pointOf(trTo ?? '', 'target', 'translation to')
    translation = [to[0] - from[0], to[1] - from[1], to[2] - from[2]]
  } else if (kind === 'direction_distance' || kind === 'directive_length') {
    let distance = 0
    if (kind === 'direction_distance') {
      const raw = cfg.distance
      const value = Number(raw ?? 20)
      if (!Number.isFinite(value)) {
        throw new Error(`transform: distance must be a finite number, got ${raw}`)
      }
      if (value < 0) {
        throw new Error(`transform: distance must be 0 or more, got ${value}`)
      }
      distance = value
    }
    translation = resolveDirectionStep(
      {
        mode: kind,
        query: (cfg.direction_query as string | undefined) ?? '',
        storedDirection: undefined,
        invert: cfg.invert === true,
        pitch: distance,
      },
      {
        leaf: 'transform',
        label: 'direction',
        globalRepo,
        partStore,
        occ: { oc, scope, table },
        featuresById,
        missingHint: 'pick a straight edge, sketch line, face or plane',
        directiveLengthHint: 'pick a straight edge, sketch line, cylinder or cone',
      },
    )
  } else if (kind !== 'manual') {
    // transformTranslationKindOf only returns a kind the branch above handled;
    // this guard keeps a future variant from silently falling back to manual.
    throw new Error(`transform: unsupported translation kind ${JSON.stringify(kind)}`)
  }

  const rotationAngle = Number(cfg.rotation_angle ?? 0.0)
  // The Euler triple and the axis spellings are alternatives. Presence is by
  // key on both sides, so an all-zero triple (or a stored angle of 0) still
  // counts as chosen and cannot slip past the ambiguity check. rotation_axis_origin
  // stays legal with the triple: it is the pivot.
  const eulerPresent = Object.hasOwn(cfg, 'rotation_euler')
  const axisSpellings = ['rotation_axis', 'rotation_angle', 'rotation_axis_direction']
    .filter((key) => Object.hasOwn(cfg, key))
  if (eulerPresent && axisSpellings.length > 0) {
    throw new Error(
      `transform: rotation_euler cannot be combined with ${axisSpellings.join(', ')}; ` +
        'use the Euler triple or one axis spelling, not both. Clear the other with a null value ' +
        '(set_transform_field with value: null).',
    )
  }
  let eulerRotation: { axis: [number, number, number]; angle: number } | null = null
  if (eulerPresent) {
    const eulerRaw = cfg.rotation_euler
    if (
      !Array.isArray(eulerRaw) || eulerRaw.length !== 3
      || !eulerRaw.every((component) => typeof component === 'number' && Number.isFinite(component))
    ) {
      throw new Error(
        `transform: rotation_euler must be three finite numbers of degrees, got ${JSON.stringify(eulerRaw)}`,
      )
    }
    const radians: [number, number, number] = [
      (eulerRaw[0] * Math.PI) / 180,
      (eulerRaw[1] * Math.PI) / 180,
      (eulerRaw[2] * Math.PI) / 180,
    ]
    // One quaternion -> one axis and angle -> one Trsf: the same composition
    // path as rotation_angle, so the Euler turn lands between scale and
    // translation rather than as three chained Multiply calls.
    eulerRotation = quatToAxisAngle(quatFromEulerXyz(radians))
  }
  // NaN is falsy: without this guard a hand-edited NaN skipped BOTH the
  // missing-axis error below and the rotation itself, silently solving a
  // different transform than asked for.
  if (!Number.isFinite(rotationAngle)) {
    throw new Error(`transform: rotation_angle must be a finite number, got ${cfg.rotation_angle}`)
  }
  let rotationAxisOrigin = (cfg.rotation_axis_origin as number[] | undefined) ?? null
  let rotationAxisDirection = (cfg.rotation_axis_direction as number[] | undefined) ?? null
  const axisQuery = cfg.rotation_axis as string | undefined
  if (rotationAngle && !axisQuery && !rotationAxisOrigin && !rotationAxisDirection) {
    throw new Error(
      `transform: rotation_angle is ${rotationAngle} but no rotation axis specified; ` +
        'provide rotation_axis, rotation_axis_origin+direction, or set rotation_angle=0',
    )
  }
  if (axisQuery) {
    // The guard reads the record through the plane spelling path, so a bare
    // Front/Top/Right (a plane this field accepts, where the repo only holds
    // builtin_plane_*) is a resolved pick rather than "no longer resolves".
    const axisRef = lookupPlaneRecord(globalRepo, axisQuery, partStore)
    if (axisRef === null) {
      throw new Error(
        `transform: ${pickPhrase('rotation axis', axisQuery, { featuresById })} no longer resolves`,
      )
    }
    // An explicit direction from cfg already counts as resolved: the pair is the
    // author's axis spelling and the query only supplements it, so a pick that
    // derives nothing beside one is accepted rather than refused.
    let axisResolved = rotationAxisDirection !== null
    // The shared strict resolver reads every axis carrier: straight and circular
    // edges, a cylinder face's frame, sketch lines and circles, and a datum
    // plane's normal. A face is refused outright: a centroid is not an axis
    // point. A pick it cannot read is refused by name below, never silently
    // rotated about a world axis.
    const axis = resolveAxisQueryStrict(axisQuery, globalRepo, partStore, 'transform')
    if (axis !== null) {
      rotationAxisOrigin = [...axis[0]]
      rotationAxisDirection = [...axis[1]]
      axisResolved = true
    }
    // Without an explicit direction, a pick that resolves to nothing (a
    // zero-length edge included) must fail loud instead of letting the
    // composition fall back to world Z and commit an arbitrary rotation as a
    // normal solve.
    if (!axisResolved && rotationAngle) {
      throw new Error(
        `transform: ${pickPhrase('rotation axis', axisQuery, { featuresById })} is not an axis; ` +
          `pick ${ROTATION_AXIS_PICKS}`,
      )
    }
  }

  const scale = Number(cfg.scale ?? 1.0)
  // NaN passes the `scale !== 1.0` check and would reach makeScaleTrsf.
  if (!Number.isFinite(scale)) {
    throw new Error(`transform: scale must be a finite number, got ${cfg.scale}`)
  }
  let scaleCenter = (cfg.scale_center as number[] | undefined) ?? null
  const scaleCenterQuery = cfg.scale_center_from as string | undefined
  if (scaleCenterQuery) {
    const ptRef = globalRepo.query(scaleCenterQuery, null, partStore) as Dict | null
    if (ptRef === null) {
    throw new Error(
      `transform: ${pickPhrase('scale center', scaleCenterQuery, { featuresById })} no longer resolves`,
    )
  }
    scaleCenter = getPoint3d(ptRef, globalRepo)
  }

  // Compose the same transform pipeline applyTransformShape uses so we can
  // capture the builder's subshape mapping for name re-keying/remapping. Built
  // ONCE and reused for every picked body -- that is what "applied equally"
  // means, and it also keeps a query-driven axis or scale centre from being
  // re-resolved per body.
  const combined = scope.track(new oc.gp_Trsf_1())
  if (translation) {
    combined.Multiply(makeTranslationTrsf(oc, scope, translation[0], translation[1], translation[2]))
  }
  if (eulerRotation !== null) {
    combined.Multiply(
      makeRotationTrsf(oc, scope, rotationAxisOrigin ?? [0, 0, 0], eulerRotation.axis, eulerRotation.angle),
    )
  } else if (rotationAngle) {
    const dir = rotationAxisDirection ?? [0, 0, 1]
    if (Math.hypot(dir[0], dir[1], dir[2]) < 1e-10) {
      throw new Error('transform: rotation axis direction must be a non-zero vector')
    }
    combined.Multiply(makeRotationTrsf(oc, scope, rotationAxisOrigin ?? [0, 0, 0], dir, (rotationAngle * Math.PI) / 180))
  }
  if (scale !== 1.0) {
    combined.Multiply(makeScaleTrsf(oc, scope, scaleCenter ?? [0, 0, 0], scale))
  }

  const operation = (cfg.operation as string) ?? 'new'
  const partIds: string[] = []
  // A scaled bore is no standard thread, so a scale drops the threads. In place
  // the bore faces keep their UUIDs, so the drop has to name them.
  const carried: ThreadSiteData[] = []
  const scaledAway: ThreadSiteData[] = []
  const carryThreads = (part: PartSolid, boreUuid: (uuid: string) => string): void => {
    const sites = markSitesOfPart(globalRepo, part)
    if (scale !== 1.0) scaledAway.push(...sites)
    else carried.push(...carryMarkSites(oc, scope, sites, combined, boreUuid))
  }
  let consumedReplace: string | null = null  // a source the replace resplit deleted (defensive)
  sources.forEach(({ body: sourceBody, shape: sourceHandle }, index) => {
    const sourceShape = table.get<OccShape>(sourceHandle)
    const sourceNames: NameMaps = readPartNames(oc, scope, sourceShape, sourceBody)
    // One transform copy per source body, so there is nothing per-instance to
    // hoist: the source rows are read once here, per body (M37 Change 2a).
    const rows = readSourceFaceRows(
      oc, scope, sourceShape, sourceNames.faceNames, sourceNames.faceAncestry, sourceNames.capAncestry, sourceNames.faceOwner,
    )
    const { shape: newShape, builder } = transformCopyWithMapping(oc, scope, sourceShape, combined)
    carryThreads(sourceBody, operation === 'replace'
      ? (uuid) => uuid
      : (uuid) => mintCopyUuid(uuid, (source) => arrayInstancePath(source, featureId, index)))

    if (operation === 'replace') {
      const names = rekeyNamesForTransformedPart(oc, scope, newShape, sourceShape, sourceNames, builder, featureId)
      // A rigid transform cannot disconnect a body, but a non-uniform scale is in
      // the same composed Trsf, so this goes through the one path anyway rather
      // than resting on that argument.
      const ids = resplitPart(oc, scope, table, partStore, sourceBody, scope.track(newShape), featureId, names)
      if (ids.length === 0) {
        // Defensive: a transform copy cannot consume its source, but if the
        // resplit ever deleted it there is nothing to register here; the
        // post-loop guard turns that into a "nothing survives" result.
        consumedReplace = sourceBody.id
        return
      }
      partIds.push(...ids)
      sourceBody.modified_by = [...(sourceBody.modified_by ?? []), featureId]
      return
    }
    // `index` is the instance index the lineage remap mints fresh construction
    // UUIDs from, so two picked bodies cannot end up sharing face/edge UUIDs.
    // The new-body ids all share one base: `registerSplitParts`' collision walk
    // then composes them into one flat, gap-free `body_<feature>[_n]` run.
    const names = rebuildNamesForTransformedCopy(oc, scope, newShape, rows, featureId, index, builder)
    partIds.push(...registerSplitParts(oc, scope, table, partStore, scope.track(newShape), {
      id: 'body_' + featureId, createdBy: featureId, sketchId: sourceBody.sketch_id,
      profileQueries: sourceBody.profile_queries, precision: sourceBody.precision, ...names,
    }))
  })
  if (partIds.length === 0 && consumedReplace !== null) {
    // Every picked source was consumed (defensive; see the replace branch).
    // body_ids: [] says nothing survives; body_id names the body the feature
    // row points at.
    return {
      status: 'ok',
      body_id: consumedReplace,
      body_ids: [],
      operation: 'replace',
      solver_warning: `transform: the replace removed all of part '${consumedReplace}'; the part was deleted`,
    }
  }
  const result: TransformResult = {
    status: 'ok',
    body_id: partIds[0],
    body_ids: partIds,
    operation: operation === 'replace' ? 'replace' : 'new',
    ...markResult(carried),
  }
  if (scaledAway.length > 0) {
    if (operation === 'replace') {
      result.thread = { sites: [], dropped: scaledAway.flatMap((site) => site.wall_uuids) }
    }
    const sizes = [...new Set(scaledAway.map((site) =>
      site.mark.type === 'thread' ? threadName(site.mark) : site.mark.type,
    ))].join(', ')
    result.solver_warning = `transform: the scaled part has no thread any more; a scaled ${sizes} is not a standard size`
  }
  return result
}

/**
 * True when a reflection puts a tool exactly where it already was: the mirrored
 * copy occupies the same solid as the source, so applying it changes nothing.
 * A reflection is an isometry, so equal volume plus an equal bound is the cheap
 * prefilter; the common volume settles partial overlaps the bounds cannot see.
 * The cost is one Common per source on a feature mirror, never on a pattern.
 */
function reflectsOntoSelf(oc: OccModule, scope: DisposeScope, source: OccShape, reflected: OccShape): boolean {
  const sourceVolume = volumeOf(oc, scope, source)
  if (sourceVolume <= 0) return false
  const reflectedVolume = volumeOf(oc, scope, reflected)
  const tolerance = Math.max(1e-9, Math.abs(sourceVolume) * 1e-7)
  if (Math.abs(sourceVolume - reflectedVolume) > tolerance) return false
  const a = shapeBndBox(oc, scope, source)
  const b = shapeBndBox(oc, scope, reflected)
  const scale = Math.max(1, a.diagonal)
  for (let axis = 0; axis < 3; axis++) {
    if (Math.abs(a.min[axis] - b.min[axis]) > 1e-6 * scale) return false
    if (Math.abs(a.max[axis] - b.max[axis]) > 1e-6 * scale) return false
  }
  const common = booleanWithHistory(oc, scope, source, reflected, 'common')
  const shared = volumeOf(oc, scope, scope.track(common.shape))
  return Math.abs(shared - sourceVolume) <= tolerance
}

/** Solve a mirror feature (mirrors `_solve_mirror`). */
export function solveMirror(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  featuresById: Record<string, Dict> = {},
  solveContext: { variables: Record<string, number>; laterVariables: Record<string, number> } = {
    variables: {}, laterVariables: {},
  },
): TransformResult {
  const featureId = (feature.id as string) ?? ''
  // Params live in the kind sub-dict only; see solveTransform.
  const cfg = (feature.mirror as Dict) ?? {}
  const subject = mirrorSubject(cfg)

  // A feature mirror reapplies each source's own add or cut reflected about the
  // plane. keep_original and merge describe a whole-body reflection, where the
  // original can be dropped and the copy fused or spawned; a feature copy always
  // stays inside the body the source shaped and never replaces the original, so
  // the two flags have no meaning. Refuse them by name rather than ignore them.
  if (subject === 'feature') {
    for (const field of ['keep_original', 'merge'] as const) {
      if (cfg[field] !== undefined) {
        throw new Error(
          `mirror: ${field} means nothing for a feature mirror; the source's own add or cut is ` +
            'reapplied reflected inside the same part, so the original always stays',
        )
      }
    }
    const planeQuery = (cfg.plane as string) ?? ''
    if (!planeQuery) throw new NeedsPickError('mirror: plane is required')
    const { origin, normal } = resolvePlaneRef(globalRepo, planeQuery, partStore, 'mirror')
    const trsf = makeMirrorTrsf(oc, scope, origin, normal)
    const result = solveFeaturePattern(
      oc, scope, table, feature, cfg, globalRepo, partStore, featuresById, solveContext,
      [{ key: 'm', trsf }], [],
      {},
      {
        noun: 'mirror',
        opName: 'mirror',
        coincides: (tool, copy) => reflectsOntoSelf(oc, scope, tool, copy),
      },
    )
    return {
      status: result.status,
      body_id: result.body_id,
      body_ids: result.body_ids,
      operation: result.operation ?? 'cut',
      ...(result.solver_warning !== undefined ? { solver_warning: result.solver_warning } : {}),
      ...(result.exception !== undefined ? { exception: result.exception } : {}),
      ...(result.thread !== undefined ? { thread: result.thread } : {}),
    }
  }

  const partQuery = (cfg.body as string) ?? ''
  if (!partQuery) throw new NeedsPickError('mirror: part is required; pick a part to mirror')
  const sourcePart = resolvePart(partQuery, partStore)
  if (sourcePart.shape === null) {
    throw new Error(
      `mirror: ${pickPhrase('part', partQuery, { featuresById })} no longer resolves`,
    )
  }

  const planeQuery = (cfg.plane as string) ?? ''
  if (!planeQuery) throw new NeedsPickError('mirror: plane is required')
  const { origin, normal } = resolvePlaneRef(globalRepo, planeQuery, partStore, 'mirror')

  const keepOriginal = (cfg.keep_original as boolean) ?? true
  const merge = (cfg.merge as boolean) ?? true

  const sourceShape = table.get<OccShape>(sourcePart.shape)
  const sourceNames: NameMaps = readPartNames(oc, scope, sourceShape, sourcePart)
  // One mirror copy of one source body: no per-instance repetition, so the rows
  // are simply read once here (M37 Change 2a).
  const rows = readSourceFaceRows(
    oc, scope, sourceShape, sourceNames.faceNames, sourceNames.faceAncestry, sourceNames.capAncestry, sourceNames.faceOwner,
  )
  const trsf = makeMirrorTrsf(oc, scope, origin, normal)
  const { shape: mirroredRaw, builder } = transformCopyWithMapping(oc, scope, sourceShape, trsf)
  const mirrored = scope.track(mirroredRaw)
  // When replacing (keep_original: false), preserve the original body's face
  // UUIDs so existing picks survive. When spawning a new body, mint fresh UUIDs.
  const mirroredNames = !keepOriginal
    ? rekeyNamesForTransformedPart(oc, scope, mirrored, sourceShape, sourceNames, builder, featureId)
    : rebuildNamesForTransformedCopy(oc, scope, mirrored, rows, featureId, 0, builder)

  // Read before the part changes below: the reflected bores, named like the faces.
  const mirroredThreads = carryMarkSites(
    oc, scope, markSitesOfPart(globalRepo, sourcePart), trsf,
    keepOriginal ? (uuid) => mintCopyUuid(uuid, (source) => arrayInstancePath(source, featureId, 0)) : (uuid) => uuid,
  )

  if (!keepOriginal) {
    const partIds = resplitPart(oc, scope, table, partStore, sourcePart, scope.track(mirrored), featureId, mirroredNames)
    if (partIds.length === 0) {
      // Defensive: mirroring cannot consume a body, but if the resplit ever
      // deleted it, body_ids must not name a live id for a body that is gone.
      return {
        status: 'ok',
        body_id: sourcePart.id,
        body_ids: [],
        operation: 'replace',
        solver_warning: `mirror: the replace removed all of part '${sourcePart.id}'; the part was deleted`,
      }
    }
    sourcePart.modified_by.push(featureId)
    return { status: 'ok', body_id: partIds[0], body_ids: partIds, operation: 'replace', ...markResult(mirroredThreads) }
  }

  if (merge) {
    // A mirror is a fuse, so the merge reads the same reported precision the
    // source body carries: the mirrored copy is the same geometry.
    const precision = sourcePart.precision
    const res = booleanWithDiff(oc, scope, sourceShape, mirrored, 'fuse', {
      unifyFaces: !sourcePart.imported, precision,
    })
    const names = transferBooleanNames(oc, scope, {
      partShape: res.shape,
      faceOrigin: res.faceOrigin,
      targetFaceNames: sourceNames.faceNames,
      targetFaceAncestry: sourceNames.faceAncestry,
      targetCapAncestry: sourceNames.capAncestry,
      targetFaceOwner: sourceNames.faceOwner,
      targetEdgeOwner: sourceNames.edgeOwner,
      toolFaceNames: mirroredNames.faceNames,
      toolFaceAncestry: mirroredNames.faceAncestry,
      toolCapAncestry: mirroredNames.capAncestry,
      toolFaceOwner: mirroredNames.faceOwner,
      toolEdgeOwner: mirroredNames.edgeOwner,
      toolCreatedBy: featureId,
      // The mirrored copy already carries per-instance UUIDs, so nothing collides.
      toolUuidScope: null,
    })
    const foldedWalls = new FoldedWalls(markedWalls(globalRepo))
    foldedWalls.note(res.faceOrigin, mirroredNames.faceNames, names.faceNames)
    // "merge" is a fuse, and a body mirrored across a plane it does not reach
    // fuses into two disjoint solids: two parts, not one merged part.
    const partIds = resplitPart(
      oc, scope, table, partStore, sourcePart, scope.track(res.shape), featureId, names, null, precision,
    )
    if (partIds.length === 0) {
      // Defensive: a fuse of a body with its mirror cannot consume it, but if
      // the resplit ever deleted it, report the deletion rather than a live id.
      return {
        status: 'ok',
        body_id: sourcePart.id,
        body_ids: [],
        operation: 'merge',
        solver_warning: `mirror: the merge removed all of part '${sourcePart.id}'; the part was deleted`,
      }
    }
    sourcePart.modified_by.push(featureId)
    sourcePart.brep_diff = res.diff
    const ceiling = precision ? precisionCeilingWarning(precision) : null
    return {
      status: 'ok',
      body_id: partIds[0],
      body_ids: partIds,
      operation: 'merge',
      ...(ceiling !== null ? { solver_warning: ceiling } : {}),
      // A mirrored bore can land on a plain wall of the source.
      ...markResult(foldedWalls.carry(mirroredThreads)),
    }
  }

  const newPartId = 'body_' + featureId
  const newIds = registerSplitParts(oc, scope, table, partStore, scope.track(mirrored), {
    id: newPartId, createdBy: featureId, sketchId: sourcePart.sketch_id,
    profileQueries: sourcePart.profile_queries, precision: sourcePart.precision, ...mirroredNames,
  })
  return { status: 'ok', body_id: newIds[0], body_ids: newIds, operation: 'new', ...markResult(mirroredThreads) }
}
