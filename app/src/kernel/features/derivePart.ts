// The derive_part leaf: copies another workspace part's live solids into the
// host once at its origin, scaled into the host's frame. A derive is only new:
// each source body registers as its own body beside the host bodies. Placement
// of further copies is Instance Pattern's job.

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape, OccTrsf } from '../occ/occTypes'
import type { HandleTable } from '../occ/handleTable'
import type { PartSolid } from '../types3d'
import type { Repository } from '../query'
import type { DerivedSourceLookup } from '../derivedSourceTypes'
import type { SourceFaceRow } from '../occ/transformLineage'
import { makeScaleTrsf } from '../occ/transforms'
import {
  rebuildNamesForTransformedCopy, readSourceFaceRows, transformCopyWithMapping, type NameMaps,
} from '../occ/transformLineage'
import { readPartNames } from '../occ/partNames'
import { registerSplitParts } from './partSplit'
import { derivedFacePath, mintCopyUuid } from '../constructionName'
import { carryMarkSites, markResult, sitesOnPart } from './markCarry'
import type { ThreadSiteData } from '@/types/cad'
import { markFeatureStart } from '../featureProgress'
import { MM_PER_LENGTH_UNIT, lengthUnitOf } from '@/utils/lengthUnit'
import { INSTANCE_FUSE_CHUNK } from './patternPart'

type Dict = Record<string, unknown>

interface SourcePartCopyData {
  partId: string
  part: PartSolid
  shape: OccShape
  rows: SourceFaceRow[]
  // The marked walls on this part, in the source's own unit and place.
  marks: ThreadSiteData[]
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
    marks: entry.marks ?? [],
  }
}

interface ResolvedSourceForLeaf {
  docId: string
  name: string
  lengthUnit: DerivedSourceUnits
  solids: Record<string, PartSolid>
  table: HandleTable
  marks: readonly ThreadSiteData[]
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
    parts.push({ partId, part, shape, rows, marks: sitesOnPart(source.marks ?? [], part) })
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
  _globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  _featuresById: Record<string, Dict> = {},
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
  const source = resolveDeriveSource(solveContext.derivedSources, sourceId)
  const sourcePartData = sourceParts(oc, scope, solveContext.derivedSources, sourceId)
  const unitScale = sourceScale(source.lengthUnit, solveContext.hostLengthUnit ?? 'mm')

  const identityTransform = (): OccTrsf => {
    const trsf = scope.track(new oc.gp_Trsf_1())
    if (unitScale !== 1) trsf.Multiply(makeScaleTrsf(oc, scope, [0, 0, 0], unitScale))
    return trsf
  }
  const specs: CopySpec[] = sourcePartData.map(sourcePart => ({
    key: 'origin', source: sourcePart, trsf: identityTransform(),
  }))

  // The unit factor in the transform is a change of unit, not of size, so the
  // threads come along whatever it is.
  const threads = specs.flatMap(spec => carryMarkSites(
    oc, scope, spec.source.marks, spec.trsf,
    uuid => mintCopyUuid(uuid, source => derivedFacePath(featureId, spec.key, source)),
  ))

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
    ...markResult(threads),
  }
}
