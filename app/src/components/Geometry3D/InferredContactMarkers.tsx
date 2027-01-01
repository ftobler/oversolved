import { Line } from '@react-three/drei'
import * as THREE from 'three'
import { useScreenScale } from '@/components/Geometry3D/useScreenScale'
import { COLOR_SNAP, COLOR_HOVER, COLOR_CONSTRAINT_HOVER, highlightState } from '@/components/Geometry3D/constants'
import { usePartSelectionColor } from '@/components/Geometry3D/partSelectionColor'
import { useMarkColor } from '@/components/Viewport/markColor'
import type { SnapCandidate } from '@/utils/geometry/snapDetection'
import type { SketchPointGroup, SketchPointGroupIndex } from '@/utils/geometry/sketchPointGroups'
import { usePointGroupHighlight } from '@/components/Geometry3D/usePointGroupHighlight'
import { useEditReferences } from '@/components/editors/useEditReferences'

// A hollow ring drawn at constant pixel size, billboarded to face the camera.
// Hollow (not a filled dot) signals "inferred, not yet a real point" -- it is a
// dock contact you can hover/snap to, materialized only when constrained.
const RING_PTS: [number, number, number][] = Array.from({ length: 17 }, (_, i) => {
  const t = (i / 16) * Math.PI * 2
  return [Math.cos(t), Math.sin(t), 0]
})

function standaloneGroup(id: string, x: number, y: number): SketchPointGroup {
  const member = { id, entityId: '', vertexKey: '', x, y, px: 4, inferred: true }
  return {
    anchorId: id,
    anchor: member,
    members: [member],
    memberIds: [id],
    position: [x, y],
    dotPx: 4,
    kind: 'inferred',
  }
}

function DockRing({ x, y, px, group, editReferences }: {
  x: number; y: number; px: number; group: SketchPointGroup
  editReferences?: ReadonlySet<string>
}) {
  // The contact picks via the vertex ID layer, so hover lands on hoveredVertexId
  // and click toggles the handle into normalSelection (see useSketchIdRegistration).
  // A ring sharing a place with a real point reads the same group state as the dot,
  // including the open feature's edit references.
  const { selected, hovered, constraintHovered } = usePointGroupHighlight(group, editReferences)
  const state = highlightState(selected, hovered)
  const selectedColor = useMarkColor(usePartSelectionColor())
  const constraintHoverColor = useMarkColor(COLOR_CONSTRAINT_HOVER)
  const color = state === 'selected' ? selectedColor
    : state === 'hovered' ? COLOR_HOVER
    : constraintHovered ? constraintHoverColor
    : COLOR_SNAP
  const groupRef = useScreenScale<THREE.Group>(px, { billboard: true })
  return (
    <group ref={groupRef} position={[x, y, 0]}>
      <Line points={RING_PTS} color={color} lineWidth={selected ? 2 : 1.5} />
    </group>
  )
}

/** Persistent markers for the inferred-point set: dockable-host contacts
 *  (tangencies) UNION free curve-curve intersections. Visual-only: a contact is
 *  "just there to hover, snap to, and pick out of the soup" and stays inferred
 *  until constrained (lazy inferred materialization). Each marker disappears once
 *  materialized -- `inferredContactCandidates` omits every contact a real point
 *  already occupies, whether it was materialized through a `dock` or reached by
 *  an ordinary coincident, the real point's VertexDot standing in. Picking is via
 *  the vertex ID layer (`useSketchIdRegistration`), which carries the same
 *  `dock:`/`isect:` handles. */
/** Pure render decision: whether there is any inferred contact to draw. Kept
 *  free of hooks so it can be called from the row without React. */
export function hasInferredContactMarkers(candidates: readonly SnapCandidate[]): boolean {
  return candidates.length > 0
}

/** Pure projection of a precomputed inferred-contact set. The candidate walk
 *  (docks x vertices plus pairwise proximity filters) is memoized at the call
 *  site, so it does not re-run on unrelated store churn. */
export function InferredContactMarkers({ candidates, pointGroups }: {
  candidates: SnapCandidate[]
  pointGroups?: SketchPointGroupIndex
}) {
  const editReferences = useEditReferences()
  if (!hasInferredContactMarkers(candidates)) return null
  return (
    <>
      {candidates.map(c => {
        const group = pointGroups?.groupOf(c.id) ?? standaloneGroup(c.id, c.position[0], c.position[1])
        return (
          <DockRing
            key={c.id}
            x={c.position[0]}
            y={c.position[1]}
            px={4}
            group={group}
            editReferences={editReferences}
          />
        )
      })}
    </>
  )
}
