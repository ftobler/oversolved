// The derive_part leaf: copies another workspace part's live solids into the
// host at one location per picked target (or one copy at the origin), oriented
// and scaled into the host's frame. A `new` operation registers each copy as
// its own body; add, subtract and intersect boolean the copies into the named
// target body through the same chunked boolean-name path a pattern add takes.

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape, OccSubShape, OccTrsf } from '../occ/occTypes'
import type { HandleTable } from '../occ/handleTable'
import type { PartSolid, BrepDiff } from '../types3d'
import type { Repository } from '../query'
import type { Vec3 } from '@/utils/vec3'
import type { DerivedSourceLookup } from '../derivedSourceTypes'
import type { SourceFaceRow } from '../occ/transformLineage'
import { makeRigidTrsf, makeScaleTrsf } from '../occ/transforms'
import {
  rebuildNamesForTransformedCopy, readSourceFaceRows, transformCopyWithMapping, type NameMaps,
} from '../occ/transformLineage'
import { emptyShapeNames, mergeShapeNames, readPartNames } from '../occ/partNames'
import { booleanWithDiffMany } from '../occ/booleans'
import { SubShapeDedup } from '../occ/primitives'
import { transferBooleanNames } from './booleanLineage'
import { registerSplitParts, resplitPart, solidHoldingFaces } from './partSplit'
import { derivedFacePath, mintCopyUuid } from '../constructionName'
import { carryThreadSites, FoldedWalls, sitesOnPart, tappedBores, threadResult } from './threadCarry'
import type { ThreadSiteData } from '@/types/cad'
import { resolvePatternTargetPart } from './patternTarget'
import { markFeatureStart } from '../featureProgress'
import { NeedsPickError, extractErrorMessage } from '../errors'
import { placeOnTarget } from './instancePatternPlacement'
import { rotateTransformAboutPoint } from '@/utils/transform3d'
import { MM_PER_LENGTH_UNIT, lengthUnitOf } from '@/utils/lengthUnit'
import { sketchPointSites } from './shared/sketchPointSites'
import { INSTANCE_SITE_WORDING } from './shared/drillSite'
import {
  axisSenseContext, faceIndexCache, resolvePickTarget, type PickTarget, type PickTargetContext,
} from './shared/pickTarget'
import { resolveSketchPlane } from './postRegister'
import { sketchToWorld2d, type PlaneLike } from './shared/planes'
import { featureRows } from '@/utils/core/displayNames'
import { pickPhrase } from '@/utils/query/pickName'
import { maxPrecision, type KernelPrecision } from '../precision'
import { INSTANCE_FUSE_CHUNK } from './patternPart'

type Dict = Record<string, unknown>

interface ResolvedTarget extends PickTarget {
  identity?: string
}

interface ResolvedTargets {
  targets: ResolvedTarget[]
  warnings: string[]
  empty: boolean
}

function sketchRow(ref: string, featuresById: Record<string, Dict>): { id: string; sketch: Dict } | null {
  const id = ref.replace(/^@/, '')
  if (id === '' || id.includes('/')) return null
  const sketch = featuresById[id]
  return sketch !== undefined && sketch.kind === 'sketch' ? { id, sketch } : null
}

function sketchPoints(
  sketchId: string,
  sketch: Dict,
  globalRepo: Repository,
  featuresById: Record<string, Dict>,
): ResolvedTarget[] {
  const entities = (sketch.entities as Dict[] | undefined) ?? []
  const sites = sketchPointSites(entities, sketchId, INSTANCE_SITE_WORDING, {
    sketch, features: featureRows(featuresById),
  })
  const initial = (sketch.initial as Record<string, number[]> | undefined) ?? {}
  const solved = globalRepo.elements.get('_pt_' + sketchId) as PlaneLike | undefined
  const plane = solved ?? resolveSketchPlane(sketch.plane as string | undefined, globalRepo, {
    frameRule: sketch.frame_rule === 'legacy' ? 'legacy' : 'world-up',
  }) as PlaneLike
  const normal = unit(plane.normal)
  const out: ResolvedTarget[] = []
  for (const site of sites) {
    const id = String(site.id ?? '')
    const params = initial[id]
    if (params === undefined) continue
    const point = sketchToWorld2d([params[0] ?? 0, params[1] ?? 0], plane) as Vec3
    out.push({
      key: id,
      label: id,
      point,
      normal,
      identity: `${sketchId}:${id}`,
    })
  }
  return out
}

function unit(v: readonly number[] | null | undefined): Vec3 | null {
  if (v === null || v === undefined) return null
  const len = Math.hypot(v[0], v[1], v[2])
  return len < 1e-12 ? null : [v[0] / len, v[1] / len, v[2] / len]
}

function samePoint(a: Vec3, b: Vec3): boolean {
  return Math.abs(a[0] - b[0]) <= 1e-9
    && Math.abs(a[1] - b[1]) <= 1e-9
    && Math.abs(a[2] - b[2]) <= 1e-9
}

function sameTarget(a: ResolvedTarget, b: ResolvedTarget): boolean {
  if (a.identity !== undefined && b.identity !== undefined) return a.identity === b.identity
  return samePoint(a.point, b.point)
}

function restatedPickMessage(error: unknown): Error {
  const message = extractErrorMessage(error)
  return new Error(message.replace(/^instance_pattern:/, 'derive_part:'))
}

function resolveTargets(
  refs: readonly string[],
  ctx: PickTargetContext,
): ResolvedTargets {
  if (refs.length === 0) {
    return {
      targets: [{ key: 'origin', label: 'origin', point: [0, 0, 0], normal: null }],
      warnings: [],
      empty: true,
    }
  }
  const sense = axisSenseContext(ctx)
  const indexFor = faceIndexCache(ctx)
  const candidates: { target: ResolvedTarget; name: string }[] = []
  const warnings: string[] = []
  for (const ref of refs) {
    const row = sketchRow(ref, ctx.featuresById)
    if (row !== null) {
      let expanded: ResolvedTarget[] = []
      try {
        expanded = sketchPoints(row.id, row.sketch, ctx.globalRepo, ctx.featuresById)
      } catch {
        // The shared site rule names the hole wording; drop this row with the
        // derive's own sentence instead.
      }
      if (expanded.length === 0) {
        warnings.push(
          `derive_part: ${pickPhrase('target', ref, { featuresById: ctx.featuresById })} is not a point; it was dropped`,
        )
        continue
      }
      for (const target of expanded) {
        candidates.push({ target, name: `entity:${row.id}:${target.key}` })
      }
      continue
    }
    let target: PickTarget | null
    try {
      target = resolvePickTarget(ctx, ref, sense, indexFor)
    } catch (error) {
      throw restatedPickMessage(error)
    }
    if (target === null) {
      warnings.push(
        `derive_part: ${pickPhrase('target', ref, { featuresById: ctx.featuresById })} is not a point; it was dropped`,
      )
      continue
    }
    candidates.push({ target: { ...target, identity: undefined } as ResolvedTarget, name: ref })
  }
  const targets: ResolvedTarget[] = []
  for (const { target, name } of candidates) {
    if (targets.some(kept => sameTarget(kept, target))) {
      warnings.push(
        `derive_part: ${pickPhrase('target', name, { featuresById: ctx.featuresById })} is the same point as ` +
          'an earlier target; it was dropped',
      )
      continue
    }
    targets.push(target)
  }
  return { targets, warnings, empty: false }
}

function negate(v: Vec3): Vec3 {
  return [-v[0], -v[1], -v[2]]
}

function scaledRigidTrsf(
  oc: OccModule,
  scope: DisposeScope,
  transform: ReturnType<typeof placeOnTarget>,
  unitScale: number,
): OccTrsf {
  const combined = scope.track(new oc.gp_Trsf_1())
  combined.Multiply(makeRigidTrsf(oc, scope, transform))
  if (unitScale !== 1) combined.Multiply(makeScaleTrsf(oc, scope, [0, 0, 0], unitScale))
  return combined
}

function copyTransform(
  oc: OccModule,
  scope: DisposeScope,
  target: ResolvedTarget,
  orientation: 'normal' | 'fixed',
  rotationDeg: number,
  flip: boolean,
  unitScale: number,
): OccTrsf {
  // The source's own frame is its origin with Front's +Z normal, so its XY
  // plane lands on the target's plane.
  let placed = placeOnTarget(
    [0, 0, 0], [0, 0, 1], [1, 0, 0], target, orientation, flip,
  )
  if (rotationDeg !== 0 && Number.isFinite(rotationDeg)) {
    const rawAxis = target.normal === null ? ([0, 0, 1] as Vec3) : (flip ? negate(target.normal) : target.normal)
    const axis = unit(rawAxis) ?? ([0, 0, 1] as Vec3)
    placed = rotateTransformAboutPoint(placed, axis, (rotationDeg * Math.PI) / 180, target.point)
  }
  return scaledRigidTrsf(oc, scope, placed, unitScale)
}

function sourcePartPrecision(sources: readonly SourcePartCopyData[]): KernelPrecision | null {
  let precision: KernelPrecision | null = null
  for (const source of sources) precision = maxPrecision(precision, source.part.precision)
  return precision
}

interface SourcePartCopyData {
  partId: string
  part: PartSolid
  shape: OccShape
  rows: SourceFaceRow[]
  // The tapped bores on this part, in the source's own unit and place.
  threads: ThreadSiteData[]
}

interface CopySpec {
  key: string
  source: SourcePartCopyData
  trsf: OccTrsf
}

function copyNames(
  oc: OccModule,
  scope: DisposeScope,
  spec: CopySpec,
  featureId: string,
): { shape: OccShape; names: NameMaps } {
  const { shape: rawShape, builder } = transformCopyWithMapping(oc, scope, spec.source.shape, spec.trsf)
  const shape = scope.track(rawShape)
  const names = rebuildNamesForTransformedCopy(
    oc, scope, shape, spec.source.rows, featureId, spec.key, builder,
    (sourceUuid, feature, key) => derivedFacePath(feature, String(key), sourceUuid),
  )
  return { shape, names }
}

/** The one source build's resolve frame, shared by the leaf and its tests. */
export function resolveDeriveSource(
  lookup: DerivedSourceLookup | undefined,
  sourceId: string,
): ResolvedSourceForLeaf {
  const entry = lookup?.get(sourceId)
  if (entry === undefined) {
    throw new Error('the source part is not in this workspace')
  }
  if (entry.error !== undefined) throw new Error(entry.error)
  if (entry.failure !== undefined) {
    throw new Error(`${entry.name} does not build: ${entry.failure}`)
  }
  if (entry.missing === true || entry.solids === null || entry.table === null) {
    throw new Error(`the source part ${entry.name} is not in this workspace`)
  }
  return {
    docId: entry.docId,
    name: entry.name,
    lengthUnit: entry.lengthUnit,
    solids: entry.solids,
    table: entry.table,
    threads: entry.threads ?? [],
  }
}

interface ResolvedSourceForLeaf {
  docId: string
  name: string
  lengthUnit: DerivedSourceUnits
  solids: Record<string, PartSolid>
  table: HandleTable
  threads: readonly ThreadSiteData[]
}

type DerivedSourceUnits = 'mm' | 'inch'

function sourceParts(
  oc: OccModule,
  scope: DisposeScope,
  lookup: DerivedSourceLookup | undefined,
  sourceId: string,
): SourcePartCopyData[] {
  const source = resolveDeriveSource(lookup, sourceId)
  const parts: SourcePartCopyData[] = []
  for (const [partId, part] of Object.entries(source.solids)) {
    if (part.shape === null) continue
    const shape = source.table.get<OccShape>(part.shape)
    const names = readPartNames(oc, scope, shape, part)
    const rows = readSourceFaceRows(
      oc, scope, shape, names.faceNames, names.faceAncestry, names.capAncestry, names.faceOwner,
    )
    parts.push({ partId, part, shape, rows, threads: sitesOnPart(source.threads, part) })
  }
  if (parts.length === 0) {
    throw new Error(`${source.name} has no solid parts to derive`)
  }
  return parts
}

function sourceScale(lengthUnit: 'mm' | 'inch', hostLengthUnit: string): number {
  const sourceFactor = MM_PER_LENGTH_UNIT[lengthUnit]
  const hostFactor = MM_PER_LENGTH_UNIT[lengthUnitOf(hostLengthUnit)]
  return sourceFactor / hostFactor
}

export function solveDerivePart(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  featuresById: Record<string, Dict> = {},
  solveContext: {
    variables: Record<string, number>
    laterVariables: Record<string, number>
    derivedSources?: DerivedSourceLookup
    hostLengthUnit?: string
  } = { variables: {}, laterVariables: {} },
): Dict {
  const featureId = String(feature.id ?? '')
  const sub = (feature.derive_part as Dict | undefined) ?? {}
  const sourceId = typeof sub.source === 'string' ? sub.source : ''
  // Validate the source before any target/pick work so a missing or failed
  // source is the named red the derive shows.
  const source = resolveDeriveSource(solveContext.derivedSources, sourceId)
  const sourcePartData = sourceParts(oc, scope, solveContext.derivedSources, sourceId)
  const unitScale = sourceScale(source.lengthUnit, solveContext.hostLengthUnit ?? 'mm')

  const refs = Array.isArray(sub.targets)
    ? (sub.targets as unknown[]).filter((ref): ref is string => typeof ref === 'string' && ref !== '')
    : []
  const ctx: PickTargetContext = { oc, scope, table, globalRepo, partStore, featuresById }
  const resolved = resolveTargets(refs, ctx)
  if (!resolved.empty && resolved.targets.length === 0) {
    const message = `derive_part: no target resolved; ${resolved.warnings.join('; ') || 'the list is empty'}`
    if (refs.length === 0) throw new NeedsPickError(message)
    throw new Error(message)
  }
  const orientation = sub.orientation === 'fixed' ? 'fixed' : 'normal'
  const rotation = typeof sub.rotation === 'number' && Number.isFinite(sub.rotation)
    ? sub.rotation
    : Number(sub.rotation ?? 0) || 0
  const flip = sub.flip === true
  const operation = typeof sub.operation === 'string' && sub.operation !== '' ? sub.operation : 'new'
  const targetRef = typeof sub.target_body === 'string' ? sub.target_body : ''

  // One logical copy per target and source body. An empty target list has the
  // single identity placement at the origin (the derive-a-base case).
  const transforms = resolved.empty
    ? resolved.targets.map(() => null)
    : resolved.targets.map(target => copyTransform(oc, scope, target, orientation, rotation, flip, unitScale))
  const identityTransform = (): OccTrsf => {
    const trsf = scope.track(new oc.gp_Trsf_1())
    if (unitScale !== 1) trsf.Multiply(makeScaleTrsf(oc, scope, [0, 0, 0], unitScale))
    return trsf
  }
  const specs: CopySpec[] = []
  for (const [targetIndex, target] of resolved.targets.entries()) {
    const trsf = transforms[targetIndex] ?? identityTransform()
    for (const sourcePart of sourcePartData) {
      specs.push({ key: target.key, source: sourcePart, trsf })
    }
  }

  // The unit factor in the transform is a change of unit, not of size, so the
  // threads come along whatever it is. A subtracted bore leaves a post, which is
  // no tapped hole.
  const threads = operation === 'subtract' ? [] : specs.flatMap(spec => carryThreadSites(
    oc, scope, spec.source.threads, spec.trsf,
    uuid => mintCopyUuid(uuid, source => derivedFacePath(featureId, spec.key, source)),
  ))

  const warnings = resolved.warnings
  const baseResult = {
    resolved_targets: resolved.targets.map(target => target.label),
    target_count: resolved.targets.length,
    orientation,
    operation,
    ...(warnings.length > 0 && { solver_warning: warnings.join('; ') }),
  }

  if (operation === 'new') {
    const partIds: string[] = []
    for (let start = 0; start < specs.length; start += INSTANCE_FUSE_CHUNK) {
      markFeatureStart(featureId)
      const chunk = specs.slice(start, start + INSTANCE_FUSE_CHUNK)
      const built = chunk.map(spec => ({ spec, ...copyNames(oc, scope, spec, featureId) }))
      for (const copy of built) {
        const baseId = `body_${featureId}_${copy.spec.key}_${copy.spec.source.partId}`
        const ids = registerSplitParts(oc, scope, table, partStore, copy.shape, {
          id: baseId,
          createdBy: featureId,
          profileQueries: copy.spec.source.part.profile_queries,
          precision: copy.spec.source.part.precision ?? null,
          imported: copy.spec.source.part.imported === true,
          ...copy.names,
        })
        const importColor = copy.spec.source.part.import_color
        for (const id of ids) {
          if (importColor !== undefined) partStore[id].import_color = importColor
        }
        partIds.push(...ids)
      }
    }
    return {
      status: 'ok',
      body_id: partIds[0] ?? '',
      body_ids: partIds,
      ...baseResult,
      ...threadResult(threads),
    }
  }

  if (targetRef.trim() === '') {
    throw new NeedsPickError(`derive_part: operation '${operation}' needs a target part`)
  }
  if (operation !== 'add' && operation !== 'subtract' && operation !== 'intersect') {
    throw new Error(`derive_part: unknown operation '${operation}'`)
  }
  const receiver = resolvePatternTargetPart(targetRef, partStore, 'derive_part')
  if (receiver.shape === null) throw new Error('derive_part: the target part has no shape')
  const booleanOp = operation === 'add' ? 'fuse' : operation === 'subtract' ? 'cut' : 'common'

  let fused: OccShape = table.get<OccShape>(receiver.shape)
  let fusedNames: NameMaps = readPartNames(oc, scope, fused, receiver)
  let receiverFaces: OccShape[] = []
  const precision = maxPrecision(receiver.precision, sourcePartPrecision(sourcePartData))
  let lastDiff: BrepDiff | null = null
  const foldedWalls = new FoldedWalls(tappedBores(globalRepo))

  for (let start = 0; start < specs.length; start += INSTANCE_FUSE_CHUNK) {
    // Covers building this chunk's copies and the fuse below.
    markFeatureStart(featureId)
    const chunk = specs.slice(start, start + INSTANCE_FUSE_CHUNK)
    const built = chunk.map(spec => copyNames(oc, scope, spec, featureId))
    const firstUnion = start === 0
    const toolShapes = built.map(copy => copy.shape)
    const toolNames = emptyShapeNames()
    for (const copy of built) mergeShapeNames(toolNames, copy.names)
    const r = booleanWithDiffMany(oc, scope, fused, toolShapes, booleanOp, {
      unifyFaces: !receiver.imported,
      precision,
    })
    const nextFused = scope.track(r.shape)
    const next: OccShape[] = []
    const seen = new SubShapeDedup()
    for (const origin of r.faceOrigin) {
      if (origin.fromTool) continue
      const fromReceiver = firstUnion
        || receiverFaces.some(face => (origin.source as OccSubShape).IsSame(face as OccSubShape))
      if (fromReceiver && seen.add(origin.output as OccSubShape)) next.push(origin.output as OccShape)
    }
    if (next.length > 0) receiverFaces = next
    const names = transferBooleanNames(oc, scope, {
      partShape: nextFused,
      faceOrigin: r.faceOrigin,
      targetFaceNames: fusedNames.faceNames,
      targetFaceAncestry: fusedNames.faceAncestry,
      targetCapAncestry: fusedNames.capAncestry,
      targetFaceOwner: fusedNames.faceOwner,
      targetEdgeOwner: fusedNames.edgeOwner,
      toolFaceNames: toolNames.faceNames,
      toolFaceAncestry: toolNames.faceAncestry,
      toolCapAncestry: toolNames.capAncestry,
      toolFaceOwner: toolNames.faceOwner,
      toolEdgeOwner: toolNames.edgeOwner,
      toolCreatedBy: featureId,
      toolUuidScope: null,
    })
    foldedWalls.note(r.faceOrigin, toolNames.faceNames, names.faceNames)
    fusedNames = names
    lastDiff = r.diff
    if (!firstUnion) scope.release(fused)
    for (const copy of built) scope.release(copy.shape)
    fused = nextFused
  }
  receiver.modified_by.push(featureId)
  receiver.brep_diff = lastDiff
  const partIds = resplitPart(
    oc, scope, table, partStore, receiver, fused, featureId, fusedNames,
    solidHoldingFaces(oc, scope, fused, receiverFaces), precision,
  )
  if (partIds.length === 0) {
    return {
      status: 'ok',
      body_id: receiver.id,
      body_ids: [],
      ...baseResult,
      solver_warning: [
        warnings.length > 0 ? warnings.join('; ') : '',
        `derive_part: the ${operation} removed all of part '${receiver.id}'; the part was deleted`,
      ].filter(Boolean).join('; '),
    }
  }
  return {
    status: 'ok',
    body_id: partIds[0],
    body_ids: partIds,
    ...baseResult,
    ...threadResult(foldedWalls.carry(threads)),
  }
}
