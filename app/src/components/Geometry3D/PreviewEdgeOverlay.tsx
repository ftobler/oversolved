import { useMemo, useEffect } from 'react'
import * as THREE from 'three'
import type { EdgeData } from '@/types/cad'
import type { PartRenderItem } from '@/components/Viewport/partUtils'
import { buildEdgeSegments } from '@/components/Geometry3D/partGeometry'
import { COLOR_PREVIEW_EDGE, RENDER_ORDER_HIGHLIGHT } from '@/components/Geometry3D/constants'
import { TOL_PREVIEW_CELL } from '@/kernel/solverConstants'
import { MARK_CELL_NEIGHBOURS } from '@/picking/markPosition'
import { getSectionClipPlaneList } from '@/viewport/sectionClipping'
import { useSectionActive } from '@/viewport/useSection'
import { useMarkColor } from '@/components/Viewport/markColor'

interface PreviewEdgeOverlayProps {
  items: PartRenderItem[]
  pickItems?: PartRenderItem[]
}

interface PreviewPartEdgesProps {
  edges: EdgeData[]
  // The body's sparse seam indices: a preview ghost hides them like the solid
  // preview of the same body does.
  hiddenEdges?: number[]
  existingGeom: Map<string, EdgeCells[]> | null
}

/** The lattice cells one edge's sampled polyline occupies: `keys` to look a
 *  cell up and `cellList` to walk them. */
interface EdgeCells {
  keys: Set<string>
  cellList: Array<[number, number, number]>
}

// A position-bearing cell set for one edge, derived from its sampled polyline
// and made independent of the direction and start parameter the kernel happened
// to choose: a rebuild that re-topologizes a body without moving an edge may
// hand back the reversed orientation, and that edge is still redundant with its
// ghost. Keyed on geometry, never on the (position-independent) construction
// query: a rigidly moved edge keeps its query but lands on a different cell
// set, so a transform/mirror preview is not wrongly suppressed.
//
// The lattice is TOL_PREVIEW_CELL (solverConstants): the ladder's coarsest rung,
// four orders above every solver resolution, because what it decides is a
// rendering coincidence (is this violet line redundant with the ghost under it)
// and not geometry.
function cellOf(v: number): number {
  return Math.round(v / TOL_PREVIEW_CELL)
}

function cellKey(x: number, y: number, z: number): string {
  return x + ',' + y + ',' + z
}

function cellsFromSegments(pts: Float32Array): EdgeCells {
  const keys = new Set<string>()
  const cellList: Array<[number, number, number]> = []
  for (let i = 0; i + 3 <= pts.length; i += 3) {
    const cell: [number, number, number] = [cellOf(pts[i]), cellOf(pts[i + 1]), cellOf(pts[i + 2])]
    const key = cellKey(cell[0], cell[1], cell[2])
    if (!keys.has(key)) {
      keys.add(key)
      cellList.push(cell)
    }
  }
  return { keys, cellList }
}

/** Every cell of `a` has a partner in `b` within one lattice step on every
 *  axis, the same 27-cell probe picking's mark position index uses. That list
 *  (picking/markPosition.ts) carries the own cell first, so two passes over one
 *  unchanged curve -- the case that dominates -- settle on the first lookup.
 *  The neighbour step is what removes the boundary cliff an exact key has:
 *  samples that differ by less than the cell but straddle a boundary are the
 *  same point, and a rigidly moved edge lands hundreds of cells away. */
function covers(a: EdgeCells, b: EdgeCells): boolean {
  for (const [x, y, z] of a.cellList) {
    let hit = false
    for (const [dx, dy, dz] of MARK_CELL_NEIGHBOURS) {
      if (b.keys.has(cellKey(x + dx, y + dy, z + dz))) {
        hit = true
        break
      }
    }
    if (!hit) return false
  }
  return true
}

/** The ghosts a preview edge can possibly coincide with: any coincidence needs
 *  every cell of the edge to find a ghost cell within one lattice step, so a
 *  ghost sharing no cell is dismissed without probing a point. The overlay
 *  re-runs whenever preview geometry changes, and this index is what keeps a
 *  long model from rescanning the whole pick set per edge. */
function candidateGhosts(a: EdgeCells, index: Map<string, EdgeCells[]>): EdgeCells[] {
  const out: EdgeCells[] = []
  for (const [x, y, z] of a.cellList) {
    for (const [dx, dy, dz] of MARK_CELL_NEIGHBOURS) {
      const bucket = index.get(cellKey(x + dx, y + dy, z + dz))
      if (bucket === undefined) continue
      for (const g of bucket) {
        if (!out.includes(g)) out.push(g)
      }
    }
  }
  return out
}

// Coincidence is coverage both ways. A preview edge that covers only PART of
// its ghost, or is covered only in part by it, is a shortened or split edge:
// geometry the feature really changed, which the overlay must show.
function coincides(a: EdgeCells, b: EdgeCells): boolean {
  return covers(a, b) && covers(b, a)
}

function PreviewPartEdges({ edges, hiddenEdges, existingGeom }: PreviewPartEdgesProps) {
  // The preview is body geometry: it is cut with the same plane as the solid it
  // previews, or a pending edit would draw through the removed half.
  const sectionActive = useSectionActive()
  // A preview wire is a mark: drawn exact past the tone mapping (markColor).
  const color = useMarkColor(COLOR_PREVIEW_EDGE)
  // Tessellate each edge once; the point array feeds both the suppression cells
  // and, for the survivors, the merged BufferGeometry.
  const tessellated = useMemo(
    () => {
      const hidden = hiddenEdges && hiddenEdges.length > 0 ? new Set(hiddenEdges) : undefined
      return edges
        .filter((_edge, i) => !hidden?.has(i))
        .map((edge) => {
          const pts = buildEdgeSegments([edge])
          return { pts, cells: cellsFromSegments(pts) }
        })
    },
    [edges, hiddenEdges],
  )

  const geo = useMemo(() => {
    const survivors = existingGeom
      ? tessellated.filter(t => t.cells.cellList.length === 0 || !candidateGhosts(t.cells, existingGeom).some(g => coincides(t.cells, g)))
      : tessellated
    let total = 0
    for (const t of survivors) total += t.pts.length
    if (total === 0) return null
    // buildEdgeSegmentGeometry carries no state across edges, so the batch call
    // over a list is exactly its per-edge buffers joined in order. Splicing the
    // first-pass arrays therefore yields a byte-identical buffer for free.
    const merged = new Float32Array(total)
    let offset = 0
    for (const t of survivors) {
      merged.set(t.pts, offset)
      offset += t.pts.length
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(merged, 3))
    return g
  }, [tessellated, existingGeom])

  useEffect(() => {
    return () => { geo?.dispose() }
  }, [geo])

  if (!geo) return null

  return (
    <lineSegments geometry={geo} renderOrder={RENDER_ORDER_HIGHLIGHT}>
      <lineBasicMaterial color={color} depthTest={false} clippingPlanes={sectionActive ? getSectionClipPlaneList() : null} />
    </lineSegments>
  )
}

export default function PreviewEdgeOverlay({ items, pickItems }: PreviewEdgeOverlayProps) {
  // Geometry of every edge already drawn as a solid ghost (the before-edit pick
  // bodies). A preview edge coincident with one of these is redundant and gets
  // suppressed so the overlay highlights only what the edit actually changed.
  const existingGeom = useMemo(() => {
    if (!pickItems) return null
    // Index the ghost cells so a preview edge only ever meets the ghosts it
    // could possibly coincide with (see candidateGhosts).
    const byCell = new Map<string, EdgeCells[]>()
    for (const item of pickItems) {
      const hidden = item.hiddenEdges && item.hiddenEdges.length > 0 ? new Set(item.hiddenEdges) : undefined
      for (let i = 0; i < item.edges.length; i++) {
        if (hidden?.has(i)) continue
        const cells = cellsFromSegments(buildEdgeSegments([item.edges[i]]))
        if (cells.cellList.length === 0) continue
        for (const [x, y, z] of cells.cellList) {
          const key = cellKey(x, y, z)
          const bucket = byCell.get(key)
          if (bucket === undefined) byCell.set(key, [cells])
          else bucket.push(cells)
        }
      }
    }
    return byCell
  }, [pickItems])

  return (
    <>
      {items.map(item => {
        if (!item.visible || item.edges.length === 0) return null
        return (
          <PreviewPartEdges
            key={item.key}
            edges={item.edges}
            hiddenEdges={item.hiddenEdges}
            existingGeom={existingGeom}
          />
        )
      })}
    </>
  )
}
