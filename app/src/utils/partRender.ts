// PURE LOGIC -- no Three.js, no React refs, no stores.
// The single source of the body-to-render selection shared by the part
// viewport and the assembly render computation. It lives here, below the UI
// tree, so the assembly render path can use it without importing
// `components/Viewport/partUtils`; that module re-exports these instead of
// keeping its own copy.
//
// The feature log still owns rollback (`isInActiveRange`), never visibility: a
// body is shown or hidden by `part_style` alone (the Parts card eye).
import type { Feature, PartLook, PartResult, PartStyleEntry, EdgeData } from '@/types/cad'

export interface PartRenderItem {
  key: string
  featureId: string
  partId: string
  mesh: NonNullable<PartResult['mesh']>
  edges: EdgeData[]
  edgeQueries?: string[]
  // Per-edge creating feature, for the viewport's relation hint (Part3D reads
  // it to tint the wireframe of a selected feature).
  edgeCreatedBy?: string[]
  vertices?: [number, number, number][]
  vertexQueries?: string[]
  // The kernel's sparse display-only indices (BodyResult.hidden_edges /
  // hidden_vertices): the viewport neither draws nor picks them.
  hiddenEdges?: number[]
  hiddenVertices?: number[]
  // Sheet flat view only: the bend-zone lines, centre lines and form markers
  // that draw over the swapped flat mesh. Absent on a folded body, which also
  // means the swap did not happen (the mesh is the folded one).
  flat?: import('@/kernel/sheet/flatMesh').FlatMeshPayload
  // Assembly only: how the body looks, from its part document; absent draws the
  // assembly default.
  look?: PartLook
  visible: boolean
  // Ghost layer only: the edit being previewed consumes this body. Orthogonal to
  // `visible`, which is the user's own show/hide -- a doomed body the user hid
  // stays hidden.
  doomed?: boolean
}

/**
 * The solver's dual-world status as the render path sees it. `settling` is the
 * window between an edit closing and its exit solve applying: the editing pair
 * is held verbatim because publishing the truncated preview as the model would
 * flash a bare stack before the later features return.
 */
export type PartWorldStatus = 'full' | 'editing' | 'settling'

/** Which body layer the viewport draws: the ghost pair or the solid model. */
export type PartLayer = 'ghost' | 'solid'

/**
 * The ghost layer while an edit is previewed OR while the exit solve has not
 * applied. This is the one place the rule lives, so it is testable without the
 * three tree: the held frame is the editing frame, and the solid layer only
 * takes over once the world is full again.
 */
export function partLayerOf(ghostMode: boolean, worldStatus: PartWorldStatus): PartLayer {
  return ghostMode || worldStatus === 'settling' ? 'ghost' : 'solid'
}

function isInActiveRange(id: string, features: Feature[] | undefined, rollbackPos: number | undefined): boolean {
  if (!features || features.length === 0) return true
  const idx = features.findIndex(f => f.id === id)
  // Keep rendering bodies even when `created_by` can't be resolved
  // (e.g. imported/legacy payloads). Hiding unknown creators can blank
  // the viewport despite valid body meshes.
  if (idx < 0) return true
  return rollbackPos === undefined || idx < rollbackPos
}

/**
 * Computes which bodies should be visible given explicit user overrides.
 *
 * Returns undefined when there are no overrides (show everything).
 * Returns a Set (possibly empty) when at least one body has been explicitly
 * hidden, so that hidden bodies stay hidden instead of snapping back.
 */
export function computeEffectiveVisibleParts(
  parts: Record<string, PartResult> | undefined,
  partStyle: Record<string, PartStyleEntry>,
): Set<string> | undefined {
  const visible = new Set<string>()
  let anyExplicitHide = false
  for (const partId of Object.keys(parts || {})) {
    if (partStyle[partId]?.visible === false) {
      anyExplicitHide = true
      continue
    }
    visible.add(partId)
  }
  return (visible.size > 0 || anyExplicitHide) ? visible : undefined
}

/**
 * The bodies to draw, one item per solved body inside the active rollback
 * range. `visible` is `part_style`'s body axis alone: no feature flag hides a
 * body, so a creator the feature log does not know (an import or a legacy
 * payload) needs no special case here.
 */
export function getPartsToRender(
  parts: Record<string, PartResult> | undefined,
  features: Feature[] | undefined,
  rollbackPosition: number | undefined,
  visibleParts: Set<string> | undefined,
): PartRenderItem[] {
  const items: PartRenderItem[] = []
  if (!parts) return items

  for (const [bodyId, body] of Object.entries(parts)) {
    const createdBy = body.created_by
    if (!isInActiveRange(createdBy, features, rollbackPosition)) continue
    if (!body.mesh) continue
    const featureId = createdBy || bodyId
    const partVisible = visibleParts ? visibleParts.has(bodyId) : true

    items.push({
      key: bodyId,
      featureId,
      partId: bodyId,
      mesh: body.mesh,
      edges: body.edges ?? [],
      edgeQueries: body.edge_queries,
      edgeCreatedBy: body.edge_created_by,
      vertices: body.vertices,
      vertexQueries: body.vertex_queries,
      hiddenEdges: body.hidden_edges,
      hiddenVertices: body.hidden_vertices,
      ...(body.display_look !== undefined && { look: body.display_look }),
      // `part_style` is the body axis: no feature flag hides a body.
      visible: partVisible,
    })
  }
  return items
}
