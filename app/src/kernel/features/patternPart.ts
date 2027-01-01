// The body subject of a pattern: copy a whole body through a list of instance
// transforms and either fuse the copies into the source, fuse the whole array
// into another part (`target_body`, an add), subtract them from a target part
// (`target_body`, a cut), or spawn one new body per copy (operation "new"). The
// feature subject lives in patternFeature.ts; both share the copies the pattern
// kind built and the one shared dispatch in pattern.ts.

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape, OccSubShape } from '../occ/occTypes'
import type { HandleTable } from '../occ/handleTable'
import type { PartSolid, BrepDiff } from '../types3d'
import type { PatternCopy } from './pattern'
import type { FeatureHandle } from './featureHandles'
import { carryMarkSites, FoldedWalls, markResult } from './markCarry'
import { arrayInstancePath, mintCopyUuid } from '../constructionName'
import type { ThreadDisplayData, ThreadSiteData } from '@/types/cad'
import { resolvePart, AmbiguousPartRefError } from './shared/partResolution'
import { booleanWithDiffMany, countSolids } from '../occ/booleans'
import { transformCopyWithMapping, rebuildNamesForTransformedCopy, readSourceFaceRows, type NameMaps } from '../occ/transformLineage'
import { transferBooleanNames } from './booleanLineage'
import { registerSplitParts, resplitPart, solidHoldingFaces } from './partSplit'
import { emptyShapeNames, mergeShapeNames, readPartNames } from '../occ/partNames'
import { maxPrecision } from '../precision'
import { markFeatureStart } from '../featureProgress'
import { SubShapeDedup } from '../occ/primitives'
import { NeedsPickError } from '../errors'

type Dict = Record<string, unknown>

/** How many copies one fuse takes. Chunking bounds the live instance shapes: a
 *  count in the thousands would otherwise hold every transformed copy at once,
 *  and the release contract (arrayFuseRelease.test.ts) pins this peak. */
export const INSTANCE_FUSE_CHUNK = 16

export interface PartPatternResult {
  [key: string]: unknown
  status: string
  // The first body; `body_ids` carries the rest when instances or splits add more.
  body_id: string
  body_ids: string[]
  operation: string
  solver_warning?: string
  // Viewport drag arrows (pitch for a linear pattern, angle for a circular
  // one; a linear grid adds pitch_2).
  handles?: FeatureHandle[]
  // The copies' marked walls; the source keeps its own on its own feature.
  thread?: ThreadDisplayData
}

/** The body a body-subject pattern copies. An explicit pick is required: a
 *  default would silently pattern an arbitrary body in the store. */
export function resolvePatternSourcePart(
  sub: Dict,
  partStore: Record<string, PartSolid>,
): PartSolid {
  const ref = (sub.source_body as string) ?? ''
  if (!ref) throw new NeedsPickError('pattern: source part is required; pick a part to pattern')
  let part: PartSolid
  try {
    part = resolvePart(ref, partStore)
  } catch (e) {
    // "Names several bodies" is not "does not exist": rewriting it would tell
    // the user the body is missing while listing the ids that matched it.
    if (e instanceof AmbiguousPartRefError) throw e
    throw new Error(`pattern: source part '${ref}' not found; available part IDs: ${JSON.stringify(Object.keys(partStore))}`)
  }
  if (part.shape === null) throw new Error('pattern: source part has no shape')
  return part
}

/** Shared instance build + fuse/new dispatch for a body pattern. `mergeTarget`
 *  is the distinct part an `add` fuses the whole array into: the source becomes
 *  instance 0 of the tool set and is consumed, and the target keeps its own id
 *  and faces. Null is the fuse-into-the-source behaviour every earlier document
 *  has. `threadSites` are the tapped bores the source carries, which every copy
 *  repeats under its own face UUIDs; `foldedWalls` moves them along when a fuse
 *  merges a bore into an existing wall. */
export function applyPartPattern(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  part: PartSolid,
  copies: readonly PatternCopy[],
  operation: string,
  featureId: string,
  partStore: Record<string, PartSolid>,
  mergeTarget: PartSolid | null = null,
  threadSites: readonly ThreadSiteData[] = [],
  foldedWalls: FoldedWalls = new FoldedWalls(),
): PartPatternResult {
  if (part.shape === null) throw new Error('pattern: source part has no shape')
  if (mergeTarget !== null && mergeTarget.shape === null) {
    throw new Error('pattern: merge target part has no shape')
  }
  const sourceShape = table.get<OccShape>(part.shape)
  // Read once: every copy shares the source's names.
  let sourceNamesRead: NameMaps | null = null
  const sourceNames = (): NameMaps => (sourceNamesRead ??= readPartNames(oc, scope, sourceShape, part))

  const resultPartId = 'body_' + featureId
  const copiedThreads = copies.flatMap((copy) => carryMarkSites(
    oc, scope, threadSites, copy.trsf,
    (uuid) => mintCopyUuid(uuid, (source) => arrayInstancePath(source, featureId, copy.key)),
  ))

  if (operation === 'new') {
    // Every spawned body is an independent copy; remap construction UUIDs so
    // identical instances do not collide.
    const instances: { shape: OccShape; names: NameMaps }[] = []
    // With operation 'new' the SOURCE BODY is instance 0. Copying it produced a
    // second body coincident with the first -- two Parts rows for one visible
    // solid. Every copy therefore comes from the generated list, which never
    // contains the source, and its own key keeps its UUIDs stable as the count
    // or the skip list changes.
    // The source rows are identical for every instance, so they are read once
    // above the instance loop instead of re-explored and re-hashed per copy
    // (M37 Change 2a).
    const rows = readSourceFaceRows(
      oc, scope, sourceShape, sourceNames().faceNames, sourceNames().faceAncestry, sourceNames().capAncestry, sourceNames().faceOwner,
    )
    for (const copy of copies) {
      const { shape: instShape, builder } = transformCopyWithMapping(oc, scope, sourceShape, copy.trsf)
      const shape = scope.track(instShape)
      instances.push({
        shape,
        names: rebuildNamesForTransformedCopy(oc, scope, shape, rows, featureId, copy.key, builder),
      })
    }
    // One instance is normally one solid, so this normally mints exactly the
    // old `body_<feat>`, `body_<feat>_1`, ... run. Going through partSplit is
    // what keeps that true when the source body is itself multi-solid: the
    // instances would otherwise each copy the violation verbatim.
    const partIds: string[] = []
    for (const inst of instances) {
      partIds.push(...registerSplitParts(oc, scope, table, partStore, inst.shape, {
        id: resultPartId, createdBy: featureId, profileQueries: part.profile_queries,
        precision: part.precision, ...inst.names,
      }))
    }
    return { status: 'ok', body_id: partIds[0], body_ids: partIds, operation: 'new', ...markResult(copiedThreads) }
  }

  // operation === "add": fuse incrementally and rebuild construction names
  // after each union. The source instance keeps its original UUIDs; copied
  // instances get instance-specific UUIDs so the fused body has no collisions.
  // Same one-read-per-instance-loop hoist as the new branch: the source rows
  // are identical for every instance (M37 Change 2a).
  const rows = readSourceFaceRows(
    oc, scope, sourceShape, sourceNames().faceNames, sourceNames().faceAncestry, sourceNames().capAncestry, sourceNames().faceOwner,
  )
  const buildCopy = (copy: PatternCopy): { shape: OccShape; names: NameMaps } => {
    const { shape: instShape, builder } = transformCopyWithMapping(oc, scope, sourceShape, copy.trsf)
    const shape = scope.track(instShape)
    return { shape, names: rebuildNamesForTransformedCopy(oc, scope, shape, rows, featureId, copy.key, builder) }
  }

  // The part the array fuses into: the merge target when one is set, else the
  // source itself. Both are whole parts whose shape the HandleTable owns, so
  // the release rule below is the same whichever seeds `fused`.
  const receiver = mergeTarget ?? part
  // The merge widens by the max reported precision over the receiver and the
  // source, the same rule every other add follows (features/partOps.ts).
  const precision = mergeTarget === null
    ? (part.precision ?? null)
    : maxPrecision(receiver.precision, part.precision)
  // The source instance keeps its original UUIDs; copied instances get
  // instance-specific UUIDs so the fused body has no collisions. The source
  // holds instance 0 and every transform is a copy, so the loop starts at 0.
  let fused: OccShape = mergeTarget === null ? sourceShape : table.get<OccShape>(receiver.shape!)
  let fusedNames: NameMaps = mergeTarget === null ? sourceNames() : readPartNames(oc, scope, fused, receiver)
  let lastDiff: BrepDiff | null = null
  // The receiver's own faces, tracked through every union by the boolean's face
  // origin. Whole-solid IsSame does not survive the clean pass on a multi-face
  // body (measured: a fused rail loses it on the first disjoint union), while
  // the face lineage does; a solid is then identified by any of its own faces.
  // Without this the split ranked siblings by centroid and gave the receiver's
  // id to a copy. The first union already carries every surviving receiver face
  // (an unchanged one included), which is the same seed either subject gets.
  let receiverFaces: OccShape[] = []
  // Chunk the copies into one boolean each. One fuse per copy grew the target
  // quadratically; one fuse for thousands of copies would hold every instance
  // at once. On the batch path the chunk is built immediately before its
  // boolean and released after the names transfer, so the live instance peak
  // is the chunk size.
  //
  // Below one full chunk the copies stay on the one-at-a-time path: the chunk
  // is built once, then each copy is fused and released in turn. The batch is
  // a long-pattern optimization; a short array is a handful of cheap fuses,
  // and it is the shape every document built before the batch already has.
  // Its combined history also attributes an overlapping weld to a different
  // input than the sequential fuse, which moved a source face UUID under an
  // upstream resize (fuzz seed 235) and put UnifySameDomain on the
  // coincident-face spin (seed 535) as soon as the fuzz's three-copy arrays
  // switched to the batch.
  const batchCopies = copies.length >= INSTANCE_FUSE_CHUNK
  // With a merge target the source is instance 0 of the tool set, so a count
  // that leaves no copy still fuses it into the target ("this part into that
  // part"); the empty chunk carries it alone.
  const chunks: { copies: PatternCopy[]; includeSource: boolean }[] = []
  for (let start = 0; start < copies.length; start += INSTANCE_FUSE_CHUNK) {
    chunks.push({
      copies: copies.slice(start, start + INSTANCE_FUSE_CHUNK),
      includeSource: mergeTarget !== null && start === 0,
    })
  }
  if (chunks.length === 0 && mergeTarget !== null) chunks.push({ copies: [], includeSource: true })
  for (const chunk of chunks) {
    // Covers building this chunk's copies; each fuse below marks again.
    markFeatureStart(featureId)
    const built: { shape: OccShape; names: NameMaps }[] = chunk.copies.map(buildCopy)
    const groups = built.length === 0 ? [[]] : batchCopies ? [built] : built.map((copy) => [copy])
    for (const [groupIndex, group] of groups.entries()) {
      markFeatureStart(featureId)
      const firstUnion = chunk === chunks[0] && groupIndex === 0
      const toolShapes: OccShape[] = group.map((copy) => copy.shape)
      const toolNames = emptyShapeNames()
      for (const copy of group) mergeShapeNames(toolNames, copy.names)
      if (chunk.includeSource && firstUnion) {
        // The source is instance 0 of the array. Its own names and UUIDs ride
        // through untouched, so its faces keep their original creator even
        // though the part row is consumed into the target.
        toolShapes.unshift(sourceShape)
        mergeShapeNames(toolNames, sourceNames())
      }
      const r = booleanWithDiffMany(
        oc, scope, fused, toolShapes, 'fuse',
        { unifyFaces: !receiver.imported, precision },
      )
      const nextFused = scope.track(r.shape)
      const next: OccShape[] = []
      const seen = new SubShapeDedup()
      for (const origin of r.faceOrigin) {
        if (origin.fromTool) continue
        const fromReceiver = firstUnion
          || receiverFaces.some((face) => (origin.source as OccSubShape).IsSame(face as OccSubShape))
        if (fromReceiver && seen.add(origin.output)) next.push(origin.output as OccShape)
      }
      // An empty set means the history could not narrate the receiver at all;
      // keep the last usable set rather than turning a naming fallback into a
      // throw.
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
        // A fused source keeps its own creator: its faces are another feature's
        // material, not this pattern's copy. The copies' names already record
        // the pattern as owner, so the fallback only ever covers the source, in
        // the one group that carries it.
        toolCreatedBy: chunk.includeSource && firstUnion ? part.created_by : featureId,
        // Each instance was already remapped to its own UUIDs by
        // `rebuildNamesForTransformedCopy`, and a consumed source leaves nothing
        // else claiming its UUIDs, so nothing collides.
        toolUuidScope: null,
      })
      foldedWalls.note(r.faceOrigin, toolNames.faceNames, names.faceNames)
      fusedNames = names
      lastDiff = r.diff
      // Release ONLY here, never above. `r.faceOrigin`'s `source` entries are
      // sub-shapes OF THE OPERANDS, and transferBooleanNames downcasts and hashes
      // them. Freeing an operand before that call is a use-after-free that reads
      // plausibly and fails nowhere.
      //
      // The seed is the HandleTable-owned source (or target) shape.
      // `DisposeScope.release()` deletes a foreign object it was never tracking,
      // so releasing it would free the table's shape out from under every later
      // feature.
      const prevIsTableOwned = firstUnion
      if (!prevIsTableOwned) scope.release(fused)
      for (const copy of group) scope.release(copy.shape)
      fused = nextFused
    }
  }
  if (mergeTarget !== null) {
    // The source was instance 0 and its material now lives in the result, so it
    // is consumed like a union tool: settle the claim its producer holds on the
    // shape and drop the row before the resplit hands the target its faces'
    // UUIDs. This is boolean.ts's order, and it is what keeps one UUID from
    // naming two live faces.
    table.releaseFor(part.shape, part.modified_by.at(-1) ?? part.created_by)
    delete partStore[part.id]
  }
  receiver.modified_by.push(featureId)
  receiver.brep_diff = lastDiff
  // "add" fuses the instances into the receiver, but a pitch wider than the
  // part leaves that fuse disjoint: the union of N non-touching copies is an
  // N-solid compound, which is N parts, not one. The receiver's own solid is
  // identified by construction through the tracked face lineage, so the split
  // keeps receiver.id on that material instead of re-ranking siblings by
  // centroid.
  const partIds = resplitPart(
    oc, scope, table, partStore, receiver, fused, featureId, fusedNames,
    solidHoldingFaces(oc, scope, fused, receiverFaces), precision,
  )
  if (partIds.length === 0) {
    // A union can only be empty through a failed boolean, so this is defensive:
    // resplitBody deleted the body, and body_ids must not hand back a live id
    // for a body that is gone.
    return {
      status: 'ok',
      body_id: receiver.id,
      body_ids: [],
      operation: 'add',
      solver_warning: `pattern: the add removed all of part '${receiver.id}'; the part was deleted`,
    }
  }
  // The source is a tool as well when it goes into another part, so its own
  // bores can end up on that part's walls. One that kept its name is on record.
  const sourceThreads = foldedWalls.carry(threadSites).filter((site, i) => site !== threadSites[i])
  const thread = markResult([...sourceThreads, ...foldedWalls.carry(copiedThreads)])
  return { status: 'ok', body_id: partIds[0], body_ids: partIds, operation: 'add', ...thread }
}

/** Cut each placed copy out of the target part. The source is only the tool's
 *  geometry template and stays untouched, unless it is the target itself, which
 *  keeps its id while its own copies cut it. Copies never enter the store and
 *  their thread marks are not carried: a subtracted tool leaves a post or void,
 *  not a tapped wall. */
export function applyPartPatternCut(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  part: PartSolid,
  target: PartSolid,
  copies: readonly PatternCopy[],
  featureId: string,
  partStore: Record<string, PartSolid>,
): PartPatternResult {
  if (part.shape === null) throw new Error('pattern: source part has no shape')
  if (target.shape === null) throw new Error('pattern: target part has no shape')
  const sourceShape = table.get<OccShape>(part.shape)
  // Read once: every copy shares the source's construction names.
  const sourceNames = readPartNames(oc, scope, sourceShape, part)
  const rows = readSourceFaceRows(
    oc, scope, sourceShape, sourceNames.faceNames, sourceNames.faceAncestry, sourceNames.capAncestry, sourceNames.faceOwner,
  )
  const buildCopy = (copy: PatternCopy): { shape: OccShape; names: NameMaps } => {
    const { shape: instShape, builder } = transformCopyWithMapping(oc, scope, sourceShape, copy.trsf)
    const shape = scope.track(instShape)
    return { shape, names: rebuildNamesForTransformedCopy(oc, scope, shape, rows, featureId, copy.key, builder) }
  }
  let fused: OccShape = table.get<OccShape>(target.shape)
  let fusedNames: NameMaps = readPartNames(oc, scope, fused, target)
  // A cut widens by the max precision of the target and the source, like the
  // add path's merge.
  const precision = maxPrecision(target.precision, part.precision)
  let lastDiff: BrepDiff | null = null
  let targetFaces: OccShape[] = []
  for (let start = 0; start < copies.length; start += INSTANCE_FUSE_CHUNK) {
    markFeatureStart(featureId)
    const built = copies.slice(start, start + INSTANCE_FUSE_CHUNK).map(buildCopy)
    const toolShapes = built.map((copy) => copy.shape)
    const toolNames = emptyShapeNames()
    for (const copy of built) mergeShapeNames(toolNames, copy.names)
    const firstCut = start === 0
    const r = booleanWithDiffMany(oc, scope, fused, toolShapes, 'cut', {
      unifyFaces: !target.imported, precision,
    })
    const next = scope.track(r.shape)
    const empty = countSolids(oc, scope, next) === 0
    if (empty) {
      targetFaces = []
    } else {
      targetFaces = r.faceOrigin
        .filter((origin) => !origin.fromTool)
        .map((origin) => origin.output as OccShape)
      const names = transferBooleanNames(oc, scope, {
        partShape: next,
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
      fusedNames = names
    }
    lastDiff = r.diff
    // Release the superseded fused shape after the names transfer, never
    // before it; the seed is table-owned so it is never released here.
    if (!firstCut) scope.release(fused)
    for (const copy of built) scope.release(copy.shape)
    fused = next
    // A consumed target has no solid left for another boolean; stop early so
    // the final resplit reports the removed-all warning cleanly.
    if (empty) break
  }
  target.modified_by.push(featureId)
  target.brep_diff = lastDiff
  const preferredFirst = solidHoldingFaces(oc, scope, fused, targetFaces)
  const partIds = resplitPart(
    oc, scope, table, partStore, target, fused, featureId, fusedNames, preferredFirst, precision,
  )
  if (partIds.length === 0) {
    return {
      status: 'ok',
      body_id: target.id,
      body_ids: [],
      operation: 'cut',
      solver_warning: `instance_pattern: the cut removed all of part '${target.id}'; the part was deleted`,
    }
  }
  return { status: 'ok', body_id: partIds[0], body_ids: partIds, operation: 'cut' }
}
