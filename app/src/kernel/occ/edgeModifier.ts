// `_apply_edge_modifier`, `ocp_edge_modifier_diff`, and the public
// `apply_fillet_with_lineage` / `apply_chamfer_with_lineage`. This is the OCC adapter the
// fillet/chamfer leaf (features/filletChamfer.ts) calls to round/bevel a set of edges on a
// solid, transfer the pre-op construction names through the operation, and produce the BrepDiff.
//
// The modifier history (IsDeleted/Modified/Generated) drives both the name transfer (see
// extractNames) and the diff classification; the fillet faces generated from modified edges land
// in new_faces (no input-face preimage), so the builder's @created_by rewrite attributes them to
// the modifying feature.

import { drainList, type DisposeScope } from './disposeScope'
import type {
  OccModule,
  OccShape,
  OccSubShape,
  OccEdgeModifierMaker,
  OccModifierHistory,
  OccOrientedShape,
} from './occTypes'
import { shapeIsValid } from './cleanup/guard'
import { healShape } from './cleanup/heal'
import { passRejected, runCleanup } from './cleanup/pipeline'
import { modifierPlan } from './cleanup/presets'
import { faceCentroid, SubShapeIndexMap } from './primitives'
import { SubShapeDedup, SubShapeMap } from './subshapeIdentity'
import { canonicalEdges, canonicalVertices, type ShapeNames } from './partNames'
import { emptyBrepDiff, type BrepDiff } from '../types3d'
import { mergeBrepDiff } from '../features/shared/brepDiff'
import { withoutCapSides } from '../queryWire'
import { splitCapSides } from '../capSideTags'
import { mintFaceUuid, filletFacePath, splitFacePath, orderSplitChildren, type SplitChild } from '../constructionName'
import {
  nameNeighboursAndDeriveEdges,
  faceSplitKey,
  shapeNormalFrame,
  normalizedWorldKey,
  type NormalFrame,
} from './constructionLineage'
import { swallowUnlessTrap } from '../errors'
import { noProgress } from './defaultArgs'

type Lineage = Record<string, string[]>
type Names = SubShapeMap<string>

/** The pre-op construction names the modifier carries forward, keyed by the input solid. */
export interface OldNames extends ShapeNames {
  createdBy: string
}

/** The rebuilt construction names after a fillet/chamfer, keyed by the output solid. */
export type NewNames = ShapeNames

/**
 * A second builder for an edge the rolling-ball maker refused: the leaf decides
 * which edges are safe and how they are named (features/endFaceBlend.ts), this
 * adapter runs the cuts and folds their results into one outcome. It exists
 * because OCC's ChFi3d cannot consume a face it was not asked to blend, while a
 * straight edge between two planes is a prism that can simply be cut.
 */
export interface EdgeFallback {
  // Whether this edge is safe, measured on the pre-modifier shape.
  qualifies(oc: OccModule, scope: DisposeScope, shape: OccShape, edge: OccShape): boolean
  // The cut for one edge on `shape`, carrying `names` (keyed to `shape`) onto
  // the result. The returned shape is untracked: the caller owns it.
  build(
    oc: OccModule,
    scope: DisposeScope,
    shape: OccShape,
    edge: OccShape,
    names: NewNames | null,
  ): { shape: OccShape; names: NewNames | null; diff: BrepDiff } | null
}

export interface EdgeModifierResult {
  shape: OccShape
  success: boolean
  reason: string | null
  names: NewNames | null
  diff: BrepDiff
  /** Indices into the `edges` argument that were not applied (not in the shape,
   *  or `addEdge` threw). Indices, not geom hashes: only the caller knows which
   *  query produced each edge, and a hash cannot be matched back to one. */
  skippedEdgeIndices: number[]
  /** Indices into the `edges` argument a fallback built after the maker refused
   *  them. Informational: the leaf names them in its note. */
  prismEdgeIndices: number[]
}

function asFace(oc: OccModule, s: OccShape): OccSubShape {
  return oc.TopoDS.Face_1(s) as OccSubShape
}

// Walk a shape's sub-shapes of one kind, downcasting each to its concrete type.
function explore(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  kind: object,
  cast: (s: OccShape) => OccShape,
): OccShape[] {
  const out: OccShape[] = []
  const exp = scope.track(new oc.TopExp_Explorer_2(shape, kind, oc.TopAbs_ShapeEnum.TopAbs_SHAPE))
  for (; exp.More(); exp.Next()) {
    const raw = scope.track(exp.Current())
    out.push(scope.track(cast(raw)))
  }
  return out
}

export function exploreFaces(oc: OccModule, scope: DisposeScope, shape: OccShape): OccShape[] {
  return explore(oc, scope, shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, (s) => oc.TopoDS.Face_1(s))
}

export function exploreEdges(oc: OccModule, scope: DisposeScope, shape: OccShape): OccShape[] {
  return explore(oc, scope, shape, oc.TopAbs_ShapeEnum.TopAbs_EDGE, (s) => oc.TopoDS.Edge_1(s))
}

/**
 * The built-solid face a Modified()/Generated() image is, by IsSame. The
 * images carry the builder's FORWARD orientation while the solid's shell
 * orients each face outward; IsSame ignores orientation, so the image and its
 * solid face are one key, and keying by the solid's own face keeps every name
 * on a sub-shape the body will hold. An image with no built-solid counterpart
 * stays itself (and is never written to the body).
 */
function builtFaceOf(builtFaces: OccShape[]): (f: OccShape) => OccSubShape {
  const builtIdx = new SubShapeIndexMap()
  builtFaces.forEach((bf, i) => builtIdx.set(bf as OccSubShape, i))
  return (f) => {
    const at = builtIdx.get(f as OccSubShape)
    return (at >= 0 ? builtFaces[at] : f) as OccSubShape
  }
}

export { builtFaceOf }

/** The name maps under construction plus the shared machinery the steps read. */
interface NameBuildContext {
  oc: OccModule
  scope: DisposeScope
  maker: OccModifierHistory
  old: OldNames
  builtFace: (f: OccShape) => OccSubShape
  faceNames: Names
  faceAncestry: Lineage
  capAncestry: Lineage
}

/**
 * Rebuilt construction-name maps after a fillet/chamfer (query-naming-by-
 * construction). Inherited faces carry their source UUID across the op by
 * `maker.Modified()` subshape identity (a split orders its children); the fillet
 * faces generated from a modified edge are minted `role=fillet` UUIDs slotted by
 * the filleted edge's UUID. Edge names are derived from the output face
 * adjacency. Geometry never enters an identity, only the split ordering.
 */
export function extractNames(
  oc: OccModule,
  scope: DisposeScope,
  maker: OccModifierHistory,
  newShape: OccShape,
  modifiedEdges: OccShape[],
  old: OldNames,
  oldFaces: OccShape[],
  newFaces: OccShape[],
  oldFaceIdx: SubShapeIndexMap,
  oldFaceModified: Map<number, OccShape[]>,
): NewNames {
  const faceNames: Names = new SubShapeMap()
  const faceAncestry: Lineage = {}
  const capAncestry: Lineage = {}
  const ctx: NameBuildContext = {
    oc, scope, maker, old,
    builtFace: builtFaceOf(newFaces),
    faceNames,
    faceAncestry,
    capAncestry,
  }

  // Step 1: old named faces -> output faces via Modified() (subshape identity).
  inheritOldFaceNames(
    oc, scope, maker, old, ctx.builtFace, faceNames, faceAncestry, oldFaces, oldFaceIdx, oldFaceModified, capAncestry,
  )

  // Step 2: modified edges -> generated fillet faces, minted role=fillet.
  mintGeneratedFilletFaces(ctx, newShape, modifiedEdges)

  // Step 3: the corner patches steps 1-2 cannot reach (generated from a vertex
  // where blends meet), named off their neighbours so their edges stay pickable.
  const { edgeNames, edgeAncestry } = nameNeighboursAndDeriveEdges(oc, scope, newShape, faceNames, faceAncestry)
  // A face the fillet carried keeps the creator its UUID already had; the
  // fillet's own new UUIDs have no entry and get the last-modifier stamp.
  return {
    faceNames, edgeNames, faceAncestry, edgeAncestry, capAncestry,
    faceOwner: old.faceOwner, edgeOwner: old.edgeOwner,
  }
}

/** Carry every named old face to its output image, keyed by the built solid's face.
 *
 * Exported and typed on the minimal [[OccModifierHistory]] so a non-fillet
 * modifier (the shell's thick-solid maker) reuses the identical carry-forward
 * rather than copying it: a face the maker reports neither deleted nor modified
 * keeps its UUID verbatim, a face that split into an ordered set of children
 * mints `split` UUIDs, and a merge collision drops both names for the neighbour
 * pass to recover. `builtFace` maps any image to the built solid's own face. */
export function inheritOldFaceNames(
  oc: OccModule,
  scope: DisposeScope,
  maker: OccModifierHistory,
  old: OldNames,
  builtFace: (f: OccShape) => OccSubShape,
  faceNames: Names,
  faceAncestry: Lineage,
  oldFaces: OccShape[],
  oldFaceIdx: SubShapeIndexMap,
  oldFaceModified: Map<number, OccShape[]>,
  // A cap's identification net follows its UUID like the ancestry does (see
  // ShapeNames); a fillet that reshapes the body must not drop it.
  capAncestry: Lineage = {},
): void {
  // Faces a merge collision already cancelled: the two faces that merged into
  // one dropped their names, so the face is up for grabs. A third face
  // modifying to the same output must not re-claim it -- topology order would
  // pick whichever, and the name was deliberately left to the neighbours.
  const mergedAway = new SubShapeMap<true>()

  for (const oldF of oldFaces) {
    const uuid = old.faceNames.get(oldF as OccSubShape)
    if (!uuid) continue
    let deleted = false
    try {
      deleted = maker.IsDeleted(oldF)
    } catch (e) {
      swallowUnlessTrap(e)
      deleted = false
    }
    if (deleted) continue
    const ancestry = old.faceAncestry[uuid] ?? []
    const capNet = old.capAncestry[uuid] ?? null
    const mods = oldFaceModified.get(oldFaceIdx.get(oldF as OccSubShape)) ?? []
    if (mods.length === 0) {
      // Unchanged face: the output holds the same face, so the UUID carries over.
      faceNames.set(builtFace(oldF), uuid)
      faceAncestry[uuid] = [...ancestry]
      if (capNet) capAncestry[uuid] = [...capNet]
    } else if (mods.length === 1) {
      const key = builtFace(mods[0])
      const prior = faceNames.get(key)
      if (prior !== undefined && prior !== uuid) {
        // Two named faces merged into one. Whichever we kept would be picked by
        // topology order, which is not construction-stable. Drop both and let
        // nameFacesFromNeighbours mint a name from the surviving neighbourhood.
        faceNames.delete(key)
        delete faceAncestry[prior]
        mergedAway.set(key, true)
        continue
      }
      if (mergedAway.has(key)) continue
      faceNames.set(key, uuid)
      faceAncestry[uuid] = [...ancestry]
      if (capNet) capAncestry[uuid] = [...capNet]
    } else {
      const ordered = orderSplitChildren(
        mods.map<SplitChild<OccShape>>((m) => ({ item: m, key: faceSplitKey(oc, scope, oldF, asFace(oc, m)) })),
      )
      if (ordered === null) continue  // ambiguous -> ancestral fallback
      ordered.forEach((m, i) => {
        const childUuid = mintFaceUuid(splitFacePath(uuid, i))
        faceNames.set(builtFace(m), childUuid)
        faceAncestry[childUuid] = splitCapSides(ancestry, i)
        if (capNet) capAncestry[childUuid] = [...capNet]
      })
    }
  }
}

/** Mint the fillet faces a modified edge generated, slotted by that edge's UUID. */
function mintGeneratedFilletFaces(
  ctx: NameBuildContext,
  newShape: OccShape,
  modifiedEdges: OccShape[],
): void {
  const { oc, scope, maker, old, builtFace, faceNames, faceAncestry } = ctx
  // Generated-face centroids are world coordinates: normalize them by the new
  // solid's span so the split-sibling refusal is relative, not unit-dependent.
  let frame: NormalFrame | null = null

  for (const edge of modifiedEdges) {
    const edgeUuid = old.edgeNames.get(edge as OccSubShape)
    if (!edgeUuid) continue
    const edgeAncestry = withoutCapSides(old.edgeAncestry[edgeUuid] ?? [])  // a blend on a rim is no cap
    let generated: OccShape[]
    try {
      generated = drainList(scope, maker.Generated(edge))
    } catch (e) {
      swallowUnlessTrap(e)
      continue
    }
    const genFaces: OccShape[] = []
    for (const g of generated) for (const gf of exploreFaces(oc, scope, g)) genFaces.push(gf)
    const base = mintFaceUuid(filletFacePath(old.createdBy, edgeUuid))
    const assign = (face: OccShape, uuid: string): void => {
      const key = builtFace(face)
      if (faceNames.has(key)) return
      faceNames.set(key, uuid)
      faceAncestry[uuid] = [...edgeAncestry]
    }
    if (genFaces.length === 1) {
      assign(genFaces[0], base)
    } else if (genFaces.length > 1) {
      frame ??= shapeNormalFrame(oc, scope, newShape)
      const f0 = frame
      const ordered = orderSplitChildren(
        genFaces.map<SplitChild<OccShape>>((f) => ({
          item: f,
          key: normalizedWorldKey(f0, faceCentroid(oc, scope, asFace(oc, f))),
        })),
      )
      if (ordered !== null) ordered.forEach((f, i) => assign(f, mintFaceUuid(splitFacePath(base, i))))
    }
  }
}

/** The faces the maker Generated() from any input edge or vertex. Every input edge,
 *  not just the applied ones: a fillet runs along the whole tangent chain of an
 *  applied edge, so blend faces also grow from edges nobody picked. */
function generatedFaces(
  oc: OccModule,
  scope: DisposeScope,
  maker: OccModifierHistory,
  oldEdges: OccShape[],
): SubShapeDedup {
  const sources: OccShape[] = [...oldEdges]
  const seenVertex = new SubShapeDedup()
  for (const e of oldEdges) {
    for (const v of canonicalVertices(oc, scope, e)) {
      if (seenVertex.has(v)) continue
      seenVertex.add(v)
      sources.push(v as unknown as OccShape)
    }
  }
  const made = new SubShapeDedup()
  for (const s of sources) {
    let generated: OccShape[]
    try {
      generated = drainList(scope, maker.Generated(s))
    } catch (e) {
      swallowUnlessTrap(e)
      continue  // a source the maker cannot narrate made nothing we can claim
    }
    for (const g of generated) for (const f of exploreFaces(oc, scope, g)) made.add(f as OccSubShape)
  }
  return made
}

/**
 * Classify the modifier output into a BrepDiff (mirrors `ocp_edge_modifier_diff`).
 * Inputs are partitioned via IsDeleted/Modified; outputs partition new vs
 * inherited by IsSame against the preimage pool.
 *
 * Typed on the minimal [[OccModifierHistory]] so a non-edge modifier
 * (delete-face's defeaturing maker) reuses the identical classification;
 * the far-edge rule below is what makes "no new faces" fall out correctly for a
 * heal-only operation.
 */
export function edgeModifierDiff(
  oc: OccModule,
  scope: DisposeScope,
  maker: OccModifierHistory,
  oldFaces: OccShape[],
  oldEdges: OccShape[],
  newFaces: OccShape[],
  newEdges: OccShape[],
  oldFaceIdx: SubShapeIndexMap,
  oldFaceModified: Map<number, OccShape[]>,
): BrepDiff {
  const diff = emptyBrepDiff()

  const classify = (
    inputs: OccShape[],
    modsOf: (s: OccShape) => OccShape[],
  ): { modified: OccShape[]; deleted: OccShape[]; preimages: OccShape[] } => {
    const modified: OccShape[] = []
    const deleted: OccShape[] = []
    const preimages: OccShape[] = []
    for (const s of inputs) {
      let isDel = false
      try {
        isDel = maker.IsDeleted(s)
      } catch (e) {
        swallowUnlessTrap(e)
        isDel = false
      }
      if (isDel) {
        deleted.push(s)
        continue
      }
      const mods = modsOf(s)
      if (mods.length > 0) {
        modified.push(s)
        preimages.push(...mods)
      } else {
        preimages.push(s)
      }
    }
    return { modified, deleted, preimages }
  }

  // Faces read the shared drain from applyEdgeModifier; edges keep their own
  // drain here (the two stay separate maps).
  const faces = classify(oldFaces, (s) => oldFaceModified.get(oldFaceIdx.get(s as OccSubShape)) ?? [])
  const edges = classify(oldEdges, (s) => drainList(scope, maker.Modified(s)))
  diff.modified_input_faces = faces.modified
  diff.deleted_input_faces = faces.deleted
  diff.modified_input_edges = edges.modified
  diff.deleted_input_edges = edges.deleted

  const walk = (
    outputs: OccShape[],
    pool: OccShape[],
    inheritedAnyway?: (s: OccShape) => boolean,
  ): { fresh: OccShape[]; inherited: OccShape[] } => {
    const fresh: OccShape[] = []
    const inherited: OccShape[] = []
    for (const s of outputs) {
      if (pool.some((p) => (s as OccSubShape).IsSame(p as OccSubShape))) {
        inherited.push(s)
        continue
      }
      if (inheritedAnyway?.(s)) {
        inherited.push(s)
        continue
      }
      fresh.push(s)
    }
    return { fresh, inherited }
  }

  // A face outside the preimage pool is new only if the modifier made it: a blend
  // or chamfer face Generated() from an edge, or a corner patch Generated() from a
  // vertex. The edge history below is known to misreport far edges; holding faces
  // to what the maker generated keeps one misreported far face from being credited
  // to the modifier and dragging all its edges along.
  const made = generatedFaces(oc, scope, maker, oldEdges)
  const of = walk(newFaces, faces.preimages, (s) => !made.has(s as OccSubShape))
  // Far-edge rule: BRepFilletAPI is an unreliable narrator -- it rebuilds the
  // whole solid and reports edges far from the filleted one as
  // IsDeleted/regenerated, so they never reach the pool and IsSame misses them.
  // Such an edge must stay inherited, so the builder does not re-attribute its
  // @created_by to the fillet (which would evict the original ancestry entry
  // and break stored edge picks like a revolve axis). See
  // bugreports/revolve_bug_20260707_151218.md. Every edge the modifier really
  // made bounds a face it made (a blend or chamfer face), so an unmatched edge
  // touching no new face is an old edge rebuilt: face history decides, no
  // geometry is compared.
  const freshFaceEdges = new SubShapeDedup()
  for (const f of of.fresh) {
    for (const e of canonicalEdges(oc, scope, f)) freshFaceEdges.add(e)
  }
  const oe = walk(newEdges, edges.preimages, (s) => !freshFaceEdges.has(s as OccSubShape))
  diff.new_faces = of.fresh
  diff.inherited_faces = of.inherited
  diff.new_edges = oe.fresh
  diff.inherited_edges = oe.inherited
  return diff
}

/**
 * The healer, the modifier's name/diff rebase and the whole-shape validity read
 * live in the cleanup layer now; these re-exports keep the modifier module's
 * public surface for the shell, defeature and test paths.
 */
export { shapeIsValid as isValidShape } from './cleanup/guard'
export { healShape }
export { rebaseDiff, rebaseNames } from './cleanup/compose'

/** What `addEdge` needs beyond the edge itself. The angle-distance chamfer has
 *  to name a reference face, and the input shape's faces are already walked by
 *  the time the add loop runs, so they are handed over rather than re-explored. */
interface AddEdgeContext {
  scope: DisposeScope
  faces: OccShape[]
}

interface ModifierSpec {
  makeMaker(shape: OccShape): OccEdgeModifierMaker
  addEdge(maker: OccEdgeModifierMaker, edge: OccShape, ctx: AddEdgeContext): void
  // The leaf's second builder for edges the maker refuses (see EdgeFallback).
  fallback?: EdgeFallback
}

function applyEdgeModifier(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  edges: OccShape[],
  spec: ModifierSpec,
  trackLineage: boolean,
  oldNames: OldNames | null = null,
): EdgeModifierResult {
  const fail = (reason: string): EdgeModifierResult => ({
    shape,
    success: false,
    reason,
    names: null,
    diff: emptyBrepDiff(),
    skippedEdgeIndices: [],
    prismEdgeIndices: [],
  })

  if ((shape as unknown as { IsNull(): boolean }).IsNull()) return fail('null_shape')

  // Old-shape face/edge walks hoisted here for extractNames, edgeModifierDiff
  // and the membership check below -- together they explored the same shape up
  // to five times per solve, minting fresh proxies each pass (L15).
  const oldFaces = exploreFaces(oc, scope, shape)
  const oldEdges = exploreEdges(oc, scope, shape)
  let maker: OccEdgeModifierMaker
  try {
    maker = scope.track(spec.makeMaker(shape))
  } catch (e) {
    swallowUnlessTrap(e)
    return fail('maker_failed')
  }

  const appliedEdges: OccShape[] = []
  const appliedIdx: number[] = []
  const skippedIdx: number[] = []
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i]
    if (!oldEdges.some((se) => (se as OccSubShape).IsSame(edge as OccSubShape))) {
      // Edge not found in the built shape -- caller should report as unresolved.
      skippedIdx.push(i)
      continue
    }
    try {
      spec.addEdge(maker, edge, { scope, faces: oldFaces })
      appliedEdges.push(edge)
      appliedIdx.push(i)
    } catch (e) {
      swallowUnlessTrap(e)
      // failed edge -- mirror Python's failed_count (no throw)
      skippedIdx.push(i)
    }
  }

  if (appliedEdges.length === 0) return fail('no_edges_applied')

  // Build one fresh maker over `list`; used by the failure diagnosis below.
  const buildFresh = (
    list: OccShape[],
  ): { ok: true; maker: OccEdgeModifierMaker; shape: OccShape } | { ok: false; reason: string } => {
    let fresh: OccEdgeModifierMaker
    try {
      fresh = scope.track(spec.makeMaker(shape))
    } catch (e) {
      swallowUnlessTrap(e)
      return { ok: false, reason: 'maker_failed' }
    }
    try {
      for (const e of list) spec.addEdge(fresh, e, { scope, faces: oldFaces })
      fresh.Build(noProgress(oc))
      if (!fresh.IsDone()) return { ok: false, reason: 'build_not_done' }
      return { ok: true, maker: fresh, shape: scope.track(fresh.Shape()) }
    } catch (e) {
      swallowUnlessTrap(e)
      return { ok: false, reason: 'build_failed' }
    }
  }

  // A subset "holds" when it builds AND its result is valid or heals: the
  // bisection below must not call a subset good whose shape the validity gate
  // further down would refuse (ppp0103: one corrupting arc sank a chamfer
  // whose other edge builds fine alone).
  const holds = (list: OccShape[]): boolean => {
    const probe = buildFresh(list)
    if (!probe.ok) return false
    let ok = shapeIsValid(oc, scope, probe.shape)
    if (!ok) {
      const healed = healShape(oc, scope, probe.shape)
      ok = healed !== null
      if (healed !== null) scope.release(healed.shape)
    }
    scope.release(probe.shape)
    return ok
  }

  // One or more picked edges can make the whole fillet/chamfer chain refuse,
  // even though the rest of the set applies cleanly (the cast-bearing repro:
  // ten edges fail as one build, eight of them build as one and two refuse
  // alone). Find the refusals by bisecting the failing set, never by
  // reordering or guessing: a subset that holds is entirely good, so only
  // failing subsets are walked down. Returns the refused `edges` indices.
  const isolateBroken = (): Set<number> => {
    const broken = new Set<number>()
    const diagnose = (positions: number[]): void => {
      if (positions.length === 0) return
      if (holds(positions.map((p) => appliedEdges[p]))) return
      if (positions.length === 1) {
        broken.add(appliedIdx[positions[0]])
        return
      }
      const mid = Math.ceil(positions.length / 2)
      diagnose(positions.slice(0, mid))
      diagnose(positions.slice(mid))
    }
    if (appliedEdges.length === 1) {
      broken.add(appliedIdx[0])
    } else {
      const all = appliedEdges.map((_, i) => i)
      const mid = Math.ceil(all.length / 2)
      diagnose(all.slice(0, mid))
      diagnose(all.slice(mid))
    }
    return broken
  }

  // Retry the good edges as ONE operation, keeping a single history for naming
  // and the diff. Null when nothing was isolated or nothing is left.
  const rebuildWithout = (broken: Set<number>): { maker: OccEdgeModifierMaker; shape: OccShape } | null => {
    const good = appliedEdges.filter((_, k) => !broken.has(appliedIdx[k]))
    if (broken.size === 0 || good.length === 0) return null
    const retry = buildFresh(good)
    if (!retry.ok) return null
    skippedIdx.push(...[...broken].sort((a, b) => a - b))
    // The probe builder tracks its shape so a failed probe can release it; a
    // successful retry hands ownership to the caller like the original maker.
    return { maker: retry.maker, shape: scope.detach(retry.shape) }
  }

  /** The fallback's cut, validity-gated like the maker's output: a cut that does
   *  not validate is refused, and one that heals is adopted healed. The layer
   *  carries the cut's names and diff onto the healed shape through the fixer's
   *  history. */
  const acceptCut = (
    cut: { shape: OccShape; names: NewNames | null; diff: BrepDiff },
  ): { shape: OccShape; names: NewNames | null; diff: BrepDiff } | null => {
    if (shapeIsValid(oc, scope, cut.shape)) return cut
    const cleaned = runCleanup(
      oc,
      scope,
      { shape: cut.shape, names: cut.names, diff: cut.diff },
      modifierPlan({ heal: 'required' }),
    )
    if (passRejected(cleaned, 'heal')) {
      scope.release(cut.shape)
      return null
    }
    scope.release(cut.shape)
    return {
      shape: cleaned.shape,
      names: cleaned.names ?? cut.names,
      diff: cleaned.diff ?? cut.diff,
    }
  }

  // The leaf's second builder, one cut per refused edge, on the result the
  // previous cut produced. The qualify gate always reads the PRE-modifier
  // `shape`: the end face and the chain are properties of the pick, and an
  // earlier cut elsewhere on the body cannot change them.
  const runFallback = (
    base: OccShape,
    baseNames: NewNames | null,
    baseDiff: BrepDiff,
    ownBase: boolean,
    candidates: number[],
  ): { shape: OccShape; names: NewNames | null; diff: BrepDiff; built: number[] } => {
    let current = base
    let names = baseNames
    let diff = baseDiff
    let own = ownBase
    const builtIndices: number[] = []
    const fallback = spec.fallback
    if (fallback === undefined) return { shape: current, names, diff, built: builtIndices }
    for (const index of candidates) {
      const edge = edges[index]
      if (edge === undefined) continue
      let qualifies = false
      try {
        qualifies = fallback.qualifies(oc, scope, shape, edge)
      } catch (e) {
        swallowUnlessTrap(e)
      }
      if (!qualifies) continue
      const cut = fallback.build(oc, scope, current, edge, names)
      if (cut === null) continue
      const accepted = acceptCut(cut)
      if (accepted === null) continue
      // A replaced base has no other owner: the maker's shape (or the previous
      // cut's) was handed to this function.
      if (own) scope.release(current)
      current = accepted.shape
      names = accepted.names
      diff = mergeBrepDiff(diff, accepted.diff)
      own = true
      builtIndices.push(index)
    }
    return { shape: current, names, diff, built: builtIndices }
  }

  const initialNames: NewNames | null = trackLineage && oldNames !== null ? oldNames : null

  let built: OccShape | null = null
  let buildReason = 'build_not_done'
  let bisected = false
  try {
    maker.Build(noProgress(oc))
    if (maker.IsDone()) built = maker.Shape()
  } catch (e) {
    swallowUnlessTrap(e)
    buildReason = 'build_failed'
  }
  if (built === null) {
    bisected = true
    const rebuilt = rebuildWithout(isolateBroken())
    if (rebuilt === null) {
      // The maker accepts none of the picks. A refused edge the leaf's fallback
      // qualifies still builds, as a prism cut on the pre-modifier body; the
      // rest stay refused with the reason the maker gave. A maker that could not
      // even be constructed is an environment failure, not a geometric refusal,
      // so it is not handed to the fallback.
      if (buildReason !== 'maker_failed') {
        const retried = runFallback(shape, initialNames, emptyBrepDiff(), false, [...appliedIdx].sort((a, b) => a - b))
        if (retried.built.length > 0) {
          return {
            shape: retried.shape,
            success: true,
            reason: null,
            names: retried.names,
            diff: retried.diff,
            skippedEdgeIndices: [...skippedIdx, ...appliedIdx.filter((i) => !retried.built.includes(i))].sort((a, b) => a - b),
            prismEdgeIndices: retried.built,
          }
        }
      }
      return fail(buildReason)
    }
    maker = rebuilt.maker
    built = rebuilt.shape
  }

  // IsDone() is not a validity claim. On a pick whose blend runs into a
  // neighbouring face, BRepFilletAPI still reports done and hands back a
  // corrupt shell: faces that overlap, an edge left lying across a face it
  // never split, a vertex dropped onto an edge without dividing it. Nothing
  // downstream looks, so that shape becomes the body and only the render shows
  // it -- edges poking through a face, a face with no border, a hole.
  //
  // Invalid does not mean corrupt, though. The common case is a blend meeting
  // at a corner whose shared edges simply lack pcurves on the new surfaces;
  // ShapeFix projects those and the shape is sound. Healing separates the two:
  // what heals was benign and its repair is adopted at the return below, what
  // does not heal is the corruption above and the operation is refused. The
  // caller reports the refusal like any other modifier failure, leaving the
  // body untouched.
  //
  // Only the DECISION happens here. The repair is substituted at the return,
  // after the name and diff extraction below have read the maker's own output.
  // This string stays on the result for debugging; it does not reach the user,
  // because `applyEdgeFeature` reports only that the blend could not be built
  // and what was asked. It names its probe's finding, not a kernel code: the
  // reported document recovers at radius 0.1 where it corrupts at 0.15.
  const INVALID = 'the operation produced invalid geometry; try a smaller radius/distance or fewer edges at once'
  // Whether the accepted build is invalid and the layer must heal it at
  // adoption. The probe below only decides that; its shape is freed at once,
  // because the heal is re-run after the names and diff exist.
  let needsHeal = false
  if (!shapeIsValid(oc, scope, built)) {
    const probe = healShape(oc, scope, built, { allowMixedOrientation: true })
    if (probe === null) {
      scope.release(built)
      // A multi-edge set that corrupts may owe it to one edge: isolate it the
      // same way a refused build is, and keep the rest as a partial result.
      if (bisected || appliedEdges.length === 1) return fail(INVALID)
      const rebuilt = rebuildWithout(isolateBroken())
      if (rebuilt === null) return fail(INVALID)
      maker = rebuilt.maker
      built = rebuilt.shape
      if (!shapeIsValid(oc, scope, built)) {
        const retry = healShape(oc, scope, built, { allowMixedOrientation: true })
        if (retry === null) {
          scope.release(built)
          return fail(INVALID)
        }
        scope.release(retry.shape)
        needsHeal = true
      }
    } else {
      scope.release(probe.shape)
      needsHeal = true
    }
  }

  // On success, `built` is untracked (caller owns it via the returned shape).
  // On failure, the old shape is returned unchanged and the caller must not
  // release it (it is still scope-owned).
  let names: NewNames | null = null
  let diff: BrepDiff
  try {
    // Drain the maker's Modified() history ONCE per old face, shared by
    // extractNames and the diff classify -- both drained the same query per
    // face today (L15). BRepFilletAPI is an unreliable narrator (see the
    // far-edge rule in edgeModifierDiff), so this edit is last and alone:
    // if the history is order- or call-count-sensitive, the shared drain
    // shows up as a diff-count change in edgeModifierReal.test.ts with one
    // candidate cause. The edge drain stays separate, in classify.
    const oldFaceIdx = new SubShapeIndexMap()
    oldFaces.forEach((f, i) => oldFaceIdx.set(f as OccSubShape, i))
    const oldFaceModified = new Map<number, OccShape[]>()
    for (const f of oldFaces) {
      oldFaceModified.set(oldFaceIdx.get(f as OccSubShape), drainList(scope, maker.Modified(f)))
    }
    const newFaces = exploreFaces(oc, scope, built)
    const newEdges = exploreEdges(oc, scope, built)
    if (trackLineage && oldNames !== null) {
      names = extractNames(oc, scope, maker, built, appliedEdges, oldNames, oldFaces, newFaces, oldFaceIdx, oldFaceModified)
    }
    try {
      diff = edgeModifierDiff(oc, scope, maker, oldFaces, oldEdges, newFaces, newEdges, oldFaceIdx, oldFaceModified)
    } catch (e) {
      swallowUnlessTrap(e)
      diff = emptyBrepDiff()
    }
  } catch (e) {
    // Release the candidate shape so a throw does not leak it.
    scope.release(built)
    throw e
  }

  // Substitute the repair only now, as the returned geometry. `names` and
  // `diff` above correlate the maker's Modified() history to its output by
  // sub-shape identity, and ShapeFix re-makes every face rather than editing it
  // in place (measured: zero IsSame survivors on a repaired blend). Reading them
  // off the healed shape instead left every inherited face looking fresh -- 11
  // of 12 on the corner corpus against 6 truly new -- so the builder
  // re-attributed the whole body's ancestry to this feature and evicted the
  // picks stored against it, the same eviction the far-edge rule in
  // edgeModifierDiff exists to prevent. The cleanup layer carries the names, the
  // diff and the merge history onto the adopted shape.
  let outShape = built
  let outNames: NewNames | null = names
  let outDiff = diff
  const cleaned = runCleanup(
    oc,
    scope,
    { shape: built, names, diff },
    modifierPlan({ heal: needsHeal ? 'required' : 'skip', allowMixedOrientation: true }),
  )
  if (needsHeal && passRejected(cleaned, 'heal')) {
    scope.release(built)
    return fail(INVALID)
  }
  outNames = cleaned.names ?? names
  outDiff = cleaned.diff ?? diff
  if (cleaned.shape !== built) {
    scope.release(built)
    outShape = cleaned.shape
  }

  // A refused edge the maker isolated can still build as a prism cut on the
  // result. One at a time, because each cut reshapes the body the next one sees.
  const refused = skippedIdx.filter((i) => appliedIdx.includes(i))
  const retried = runFallback(outShape, outNames, outDiff, true, refused)
  return {
    shape: retried.shape,
    success: true,
    reason: null,
    names: retried.names,
    diff: retried.diff,
    skippedEdgeIndices: skippedIdx.filter((i) => !retried.built.includes(i)),
    prismEdgeIndices: retried.built,
  }
}

function filletSpec(oc: OccModule, radius: number, fallback?: EdgeFallback): ModifierSpec {
  return {
    makeMaker: (shape) =>
      new oc.BRepFilletAPI_MakeFillet(shape, oc.ChFi3d_FilletShape.ChFi3d_Rational),
    addEdge: (maker, edge) => maker.Add_2(radius, edge),
    fallback,
  }
}

/**
 * The adjacent faces of `edge` as the shape walks them, each with whether the
 * face's wire uses the edge REVERSED. A manifold edge appears FORWARD in one
 * face and REVERSED in the other, which is what makes the reference face below
 * topological rather than a read of OCCT's face order.
 */
function adjacentFaceUses(
  oc: OccModule,
): (edge: OccShape, ctx: AddEdgeContext) => { face: OccShape; reverse: boolean }[] {
  // Keyed by the face list, not just filled once: a lookup handed two shapes
  // (the tests exercise both face orders) must walk the list it was given, and
  // a stale cache would quietly answer for the first shape only.
  let cachedFaces: OccShape[] | null = null
  let walked: { face: OccShape; edges: { edge: OccShape; reverse: boolean }[] }[] | null = null
  return (edge, ctx) => {
    if (walked === null || cachedFaces !== ctx.faces) {
      cachedFaces = ctx.faces
      walked = ctx.faces.map((face) => ({
        face,
        edges: exploreEdges(oc, ctx.scope, face).map((fe) => {
          // The fake modules in the unit tests carry no Orientation_1; an absent
          // or unreadable one is treated as FORWARD, so such a shape falls back to
          // the first-face answer below rather than refusing.
          let reverse = false
          try {
            const orientation = (fe as Partial<OccOrientedShape>).Orientation_1?.()
            reverse = orientation?.value === oc.TopAbs_Orientation.TopAbs_REVERSED.value
          } catch (e) {
            swallowUnlessTrap(e)
          }
          return { edge: fe, reverse }
        }),
      }))
    }
    const out: { face: OccShape; reverse: boolean }[] = []
    for (const { face, edges } of walked) {
      const hit = edges.find((e) => (e.edge as OccSubShape).IsSame(edge as OccSubShape))
      if (hit !== undefined) out.push({ face, reverse: hit.reverse })
    }
    return out
  }
}

/**
 * The face a chamfer measures its first leg on: for a manifold edge, the face
 * in whose wire the edge is used FORWARD. `reverse` takes the other face.
 *
 * OCCT promises no face order, and an upstream edit can permute the face list,
 * so the old "first face that holds the edge" answer could silently swap the
 * legs of every angle-distance chamfer. The edge's own use is topological: the
 * producing feature fixes which way the edge runs, so both faces keep their
 * FORWARD/REVERSED roles across a rebuild. A seam or single-face edge has one
 * face and ignores `reverse`. An edge whose two faces report the same use is
 * non-manifold or odd topology; the first face found keeps today's behaviour
 * rather than refusing.
 */
export function chamferReferenceFace(
  oc: OccModule,
): (edge: OccShape, ctx: AddEdgeContext, reverse: boolean) => OccShape | null {
  const usesOf = adjacentFaceUses(oc)
  return (edge, ctx, reverse) => {
    const uses = usesOf(edge, ctx)
    if (uses.length === 0) return null
    if (uses.length === 1) return uses[0].face
    const forward = uses.find((u) => !u.reverse)
    const reversed = uses.find((u) => u.reverse)
    if (forward === undefined || reversed === undefined) return uses[0].face
    return reverse ? reversed.face : forward.face
  }
}

/** The chamfer kinds the kernel can build. The document's kind field is this
 *  union; a fourth member must fail the exhaustive switch in `chamferSpec`. */
export type ChamferKind = 'distance' | 'angle_distance' | 'two_distance'

/** The parameters of one chamfer solve, independent of the document spelling. */
export interface ChamferParams {
  kind: ChamferKind
  distance: number
  // Two-distance only; absent falls back to `distance` so a doc switched to
  // the kind before typing builds symmetric instead of failing.
  distance2?: number
  // Angle-distance only, degrees.
  angleDeg?: number
  // Angle-distance and two-distance: measure the first leg on the other face.
  reverse?: boolean
}

function chamferSpec(oc: OccModule, params: ChamferParams, fallback?: EdgeFallback): ModifierSpec {
  // The unit boundary. The document authors the angle in degrees (the editor
  // labels it so, and the schema defaults it to 45), but ChFi3d takes it
  // through C `tan()`, which is radians. This is the only call site that
  // reaches `AddDA`, so the conversion belongs here.
  const angleRad = (params.angleDeg ?? 45) * (Math.PI / 180)
  const referenceFace = chamferReferenceFace(oc)
  const secondDistance = params.distance2 ?? params.distance
  return {
    makeMaker: (shape) => new oc.BRepFilletAPI_MakeChamfer(shape),
    addEdge: (maker, edge, ctx) => {
      const reverse = params.reverse === true
      switch (params.kind) {
        case 'distance':
          maker.Add_2(params.distance, edge)
          return
        case 'two_distance': {
          const face = referenceFace(edge, ctx, reverse)
          if (!face) throw new Error('chamfer: the target edge belongs to no face of the shape')
          maker.Add_3(params.distance, secondDistance, edge, face)
          return
        }
        case 'angle_distance': {
          // AddDA measures the distance on a reference face and takes the angle
          // from it, so the face is part of the call. Either adjacent face gives
          // a valid chamfer (they differ only in which leg is `distance`); the
          // FORWARD rule makes that choice the same one across rebuilds.
          const face = referenceFace(edge, ctx, reverse)
          if (!face) throw new Error('chamfer: the target edge belongs to no face of the shape')
          maker.AddDA(params.distance, angleRad, edge, face)
          return
        }
        default: {
          // A new ChamferKind must be handled above rather than silently built
          // as a symmetric chamfer.
          const unreachable: never = params.kind
          throw new Error(`chamfer: unhandled kind ${String(unreachable)}`)
        }
      }
    },
    fallback,
  }
}

/** Apply a fillet to `edges` and track lineage (mirrors `apply_fillet_with_lineage`).
 *  `fallback` is the leaf's prism cut for edges the maker refuses (see EdgeFallback). */
export function applyFilletWithLineage(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  radius: number,
  edges: OccShape[],
  oldNames: OldNames | null = null,
  fallback?: EdgeFallback,
): EdgeModifierResult {
  return applyEdgeModifier(oc, scope, shape, edges, filletSpec(oc, radius, fallback), true, oldNames)
}

/** Apply a fillet to `edges`, diff only (mirrors `apply_fillet_with_diff`). */
export function applyFilletWithDiff(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  radius: number,
  edges: OccShape[],
): EdgeModifierResult {
  return applyEdgeModifier(oc, scope, shape, edges, filletSpec(oc, radius), false)
}

/** Apply a chamfer to `edges` and track lineage (mirrors `apply_chamfer_with_lineage`). */
export function applyChamferWithLineage(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  params: ChamferParams,
  edges: OccShape[],
  oldNames: OldNames | null = null,
  fallback?: EdgeFallback,
): EdgeModifierResult {
  return applyEdgeModifier(oc, scope, shape, edges, chamferSpec(oc, params, fallback), true, oldNames)
}

/** Apply a chamfer to `edges`, diff only (mirrors `apply_chamfer_with_diff`). */
export function applyChamferWithDiff(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  params: ChamferParams,
  edges: OccShape[],
): EdgeModifierResult {
  return applyEdgeModifier(oc, scope, shape, edges, chamferSpec(oc, params), false)
}
