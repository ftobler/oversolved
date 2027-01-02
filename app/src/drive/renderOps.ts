// The headless render operations: solve a part or assembly the same way
// measure does, turn the tessellated meshes into RenderMesh records and encode
// the result as PNG. They live beside headlessOps rather than inside it to keep
// that module from growing; the kernel worker calls them in its own thread so
// rasterizing shares the engine's stall budget like every other op.

import type { EdgeData, PartResult, PartDoc, AssemblyDoc } from '@/types/cad'
import type { BoundDoc } from '@/drive/boundDoc'
import type { AssemblyBuildResponse } from '@/kernel/solveAssembly'
import type { EdgeCurve } from '@/kernel/partBundle'
import { toEdgeCurve } from '@/kernel/partBundle'
import { solveLocally } from '@/kernel/solveLocally'
import { NEVER_ABORT } from '@/kernel/builder'
import type { HeadlessAssembly } from '@/drive/headlessAssembly'
import { createHeadlessAssembly } from '@/drive/headlessAssembly'
import { partSolvePayload } from '@/drive/solveWriteBack'
import { resolveHeadlessDerivedSources } from '@/drive/headlessDerive'
import {
  MISSING_VERDICT_STATUS,
  featureProblems,
  readSolveOutcomes,
  type FeatureProblem,
} from '@/drive/featureOutcome'
import { assemblyState, docHashesOf, type AssemblyState } from '@/drive/headlessOps'
import { solveFailed } from '@/drive/assemblyOutcome'
import { partInstances } from '@/utils/assemblyMutations'
import { computeEffectiveVisibleParts } from '@/utils/partRender'
import { flattenMesh } from '@/utils/partGeometry'
import { encodePng, rasterizeMeshes, type RenderMesh, type RenderView } from '@/drive/renderPng'

export interface RenderOptions {
  docId?: string
  files?: ReadonlyMap<string, Uint8Array>
  sources?: ReadonlyMap<string, PartDoc>
  view: RenderView
  width: number
  height: number
  // The IDAT compressor; the kernel worker injects node:zlib's deflateSync so
  // production renders are compressed while pure/browser callers keep the
  // dependency-free stored-DEFLATE encoder.
  compress?: (raw: Uint8Array) => Uint8Array
}

export interface HeadlessRender {
  ok: boolean
  // Null whenever ok is false; the caller emits an image only on success.
  png: Uint8Array | null
  drawn: number
  features: FeatureProblem[]
}

export interface HeadlessAssemblyRender {
  ok: boolean
  png: Uint8Array | null
  drawn: number
  state: AssemblyState
}

/**
 * Convert a part's analytic edges to the sampler's curves without dropping any
 * slot: an empty-point spline becomes a degenerate b-spline with no points and
 * coincident endpoints, so hidden_edges indices still name the original edges.
 * The rasterizer skips a zero-length segment, so the placeholder paints nothing.
 */
export function convertRenderEdges(edges: EdgeData[], queries: string[] | undefined): EdgeCurve[] {
  return edges.map((ed, index) => {
    const id = queries?.[index] ?? ''
    if (ed.kind === 'spline' && ed.points.length === 0) {
      return {
        id,
        kind: 'b-spline',
        point: [0, 0, 0],
        endpoints: [[0, 0, 0], [0, 0, 0]],
        points: [],
      }
    }
    return toEdgeCurve(ed, id)
  })
}

function isUnavailableMessage(message: string): boolean {
  return /local solver unavailable|not provisioned/i.test(message)
}

function isUnavailableError(e: unknown): boolean {
  return isUnavailableMessage(e instanceof Error ? e.message : String(e))
}

/** The assembly's drawable meshes: hidden top-level instances and hidden leaves
 *  (a mesh.leafPath named by response.leaves[handle] with visible false) are
 *  skipped. A direct part mesh has no leafPath and is covered by its handle. */
export function assemblyRenderMeshes(
  doc: AssemblyDoc,
  response: Pick<AssemblyBuildResponse, 'bodies' | 'leaves'>,
): RenderMesh[] {
  const hiddenHandles = new Set(
    partInstances(doc).filter(instance => instance.visible === false).map(instance => instance.handle),
  )
  const meshes: RenderMesh[] = []
  for (const [handle, payloads] of Object.entries(response.bodies)) {
    if (hiddenHandles.has(handle)) continue
    const leaves = response.leaves?.[handle] ?? []
    for (const payload of payloads) {
      if (payload.leafPath !== undefined) {
        const hiddenLeaf = leaves.some(leaf => leaf.path === payload.leafPath && leaf.visible === false)
        if (hiddenLeaf) continue
      }
      if (payload.vertices.length === 0 || payload.indices.length === 0) continue
      meshes.push({
        vertices: payload.vertices,
        indices: payload.indices,
        edges: payload.edges ?? [],
        ...(payload.hiddenEdges !== undefined && { hiddenEdges: payload.hiddenEdges }),
      })
    }
  }
  return meshes
}

function encodeMeshes(
  meshes: RenderMesh[],
  opts: RenderOptions,
): Uint8Array | null {
  const rgba = rasterizeMeshes(meshes, {
    width: opts.width,
    height: opts.height,
    view: opts.view,
  })
  if (rgba === null) return null
  return encodePng(opts.width, opts.height, rgba, opts.compress)
}

/** Render a part document through the local kernel; null when unavailable. */
export async function renderHeadless(
  doc: PartDoc,
  opts: RenderOptions,
): Promise<HeadlessRender | null> {
  const docId = opts.docId ?? 'headless'
  const payload = partSolvePayload(doc, docId)
  const derivedSources = await resolveHeadlessDerivedSources(payload, docId, opts.sources, opts.files)
  const response = await solveLocally(payload, {
    shouldAbort: NEVER_ABORT,
    ...(opts.files ? { files: opts.files } : {}),
    ...(derivedSources !== undefined ? { derivedSources } : {}),
  })
  if (response === null) return null
  const byId = response.bodies as Record<string, PartResult>
  const features = featureProblems(doc, readSolveOutcomes(response.result))
  const visible = computeEffectiveVisibleParts(byId, doc.part_style ?? {})
  const meshes: RenderMesh[] = []
  for (const [partId, partResult] of Object.entries(byId)) {
    if (!partResult.mesh) continue
    if (visible !== undefined && !visible.has(partId)) continue
    let flat: { vertices: Float32Array; indices: Uint32Array }
    try {
      flat = flattenMesh(partResult.mesh)
    } catch {
      // One malformed part is skipped rather than failing the whole render,
      // mirroring the builder's per-part isolation.
      continue
    }
    if (flat.vertices.length === 0 || flat.indices.length === 0) continue
    const edges = partResult.edges !== undefined
      ? convertRenderEdges(partResult.edges, partResult.edge_queries)
      : []
    meshes.push({
      vertices: flat.vertices,
      indices: flat.indices,
      edges,
      ...(partResult.hidden_edges !== undefined && { hiddenEdges: partResult.hidden_edges }),
    })
  }
  const ok = meshes.length > 0
    && !features.some(problem => problem.status === MISSING_VERDICT_STATUS)
  const png = ok ? encodeMeshes(meshes, opts) : null
  return { ok, png, drawn: meshes.length, features }
}

/**
 * Render an assembly document through the local kernel; null when the kernel is
 * unavailable. The session is disposed in a finally and the reply's verdict is
 * built from the same capture, never a second solve.
 */
export async function renderAssemblyHeadless(
  doc: AssemblyDoc,
  parts: ReadonlyMap<string, BoundDoc>,
  opts: RenderOptions,
): Promise<HeadlessAssemblyRender | null> {
  let session: HeadlessAssembly | null = null
  let response: AssemblyBuildResponse
  let outcomes: ReturnType<HeadlessAssembly['partOutcomes']>
  try {
    session = createHeadlessAssembly({
      doc,
      parts,
      ...(opts.files && { files: opts.files }),
    })
    response = await session.solve()
    outcomes = session.partOutcomes()
  } catch (e) {
    if (isUnavailableError(e)) return null
    throw e
  } finally {
    session?.dispose()
  }
  // An unavailable OCC build is caught inside the part bundle and lands as a
  // part outcome error with an empty response; report it as an unavailable
  // kernel rather than as an assembly with no solid.
  if (Object.values(outcomes).some(outcome =>
    outcome.error !== undefined && isUnavailableMessage(outcome.error))) {
    return null
  }
  const state = assemblyState(doc, response, outcomes, docHashesOf(parts), parts)
  const meshes = assemblyRenderMeshes(doc, response)
  const ok = !solveFailed(response.status) && meshes.length > 0
  const png = ok ? encodeMeshes(meshes, opts) : null
  return { ok, png, drawn: meshes.length, state }
}
