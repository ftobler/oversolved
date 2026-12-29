import { useMemo } from 'react'
import * as THREE from 'three'
import type { ThreeEvent } from '@react-three/fiber'
import type { Topology } from '@/types/cad'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { COLOR_INACTIVE, COLOR_HOVER, COLOR_ERROR, highlightState, sketchFillRenderLayer } from '@/components/Geometry3D/constants'
import { usePartSelectionColor } from '@/components/Geometry3D/partSelectionColor'
import { buildSurfaceShapes } from '@/components/Geometry3D/surfaceShapes'
import { useEditReferences } from '@/components/editors/useEditReferences'

// 'inactive' = another sketch is being edited (this one is dimmed, no events)
// 'editing'  = this sketch is being edited (ID buffer owns entity/vertex events)
// 'view'     = no sketch is being edited (R3F mesh events handle selection)
export type TopologyMode = 'view' | 'editing' | 'inactive'

interface SurfaceMeshProps {
  shape: THREE.Shape
  query: string
  mode: TopologyMode
  buildable?: boolean
  // The open feature's held picks, highlighted like a selection.
  editReferences?: ReadonlySet<string>
}

// Fill color/opacity for a sketch area, given selection/hover state. Selection
// wins over hover; hover is suppressed while another sketch is being edited
// ('inactive'). Selection still shows when inactive so a picked area stays lit.
//
// An area the kernel provably cannot build from (buildable === false, stamped by
// topologyDecorate) takes COLOR_ERROR -- the hue this viewport already uses for
// "this will not solve" -- and sits ABOVE the normal white fill in opacity. It
// has to: the point of the mark is to reach the eye before the user picks the
// area as a profile, and a broken area drawn fainter than a working one inverts
// exactly the affordance it exists to provide. It stays under hover (0.20) so
// pointing at it still reads as a state change, and it ranks below selection,
// hover and the inactive dimming, which answer the more urgent "what am I
// acting on". The area stays pickable either way.
//
// A selected area is a shaded tint, so it takes the selection hue as authored
// and stays tone mapped like the face tints; only line marks are drawn exact.
// eslint-disable-next-line react-refresh/only-export-components -- module exports a pure style helper alongside components
export function surfaceFillStyle(
  selectedColor: string, mode: TopologyMode, isSelected: boolean, isHovered: boolean, buildable = true,
): { color: string; opacity: number } {
  // Hover is suppressed while another sketch is being edited ('inactive'), so
  // the state passed to the shared rule is the one the user can act on.
  const state = highlightState(isSelected, isHovered && mode !== 'inactive')
  if (state === 'selected') return { color: selectedColor, opacity: 0.30 }
  if (state === 'hovered') return { color: COLOR_HOVER, opacity: 0.20 }
  if (mode === 'inactive') return { color: COLOR_INACTIVE, opacity: 0.10 }
  if (!buildable) return { color: COLOR_ERROR, opacity: 0.18 }
  // Deliberately faint: the viewport blends this against the background in
  // linear light, so 0.10 white read as mid grey (93/255) on the near-black
  // page. 0.03 shows as about 42/255, against the old sRGB look of about
  // 33/255, and keeps the area well below the hover, selected and unbuildable
  // states.
  return { color: 'white', opacity: 0.03 }
}

export function SurfaceMesh({ shape, query, mode, buildable = true, editReferences }: SurfaceMeshProps) {
  const normalSelection = useSketchEditorStore(s => s.normalSelection)
  const hoveredSelectionId = useSketchEditorStore(s => s.hoveredSelectionId)

  // Selection/hover keys are the raw ancestral query, identical to what the
  // collision-id buffer stores (no wrapping) -- same convention as B-rep faces.
  const isSelected = normalSelection.has(query) || editReferences?.has(query) === true
  const isHovered = hoveredSelectionId === query
  const selectedColor = usePartSelectionColor()
  const { color, opacity } = surfaceFillStyle(selectedColor, mode, isSelected, isHovered, buildable)
  const fillLayer = sketchFillRenderLayer()

  // Decoration only -- never a selection path. The collision-id render pass is
  // the single selection source: a surface click routes through
  // useIdBufferPointerDispatch, which stores the raw query verbatim. A second
  // toggle here produced a duplicate, wrapped (`face:<fid>:<query>`) entry and
  // raced the pick-chip consume, breaking profile picking. stopPropagation
  // still guards against a mounted DrawPlane clearing the pick; onPointerMissed
  // already ignores clicks the id-buffer consumed.
  const handleClick = mode === 'inactive' ? undefined : (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation()
  }

  return (
    <mesh
      onClick={handleClick}
      renderOrder={fillLayer.renderOrder}
    >
      <shapeGeometry args={[shape]} />
      <meshBasicMaterial
        color={color}
        transparent={fillLayer.transparent}
        opacity={opacity}
        side={THREE.DoubleSide}
        depthTest={fillLayer.depthTest}
        depthWrite={fillLayer.depthWrite}
      />
    </mesh>
  )
}

interface TopologySurfacesProps {
  topology: Topology
  isEditing: boolean
  activeFeatureId?: string
}

export function TopologySurfaces({ topology, isEditing, activeFeatureId }: TopologySurfacesProps) {
  const surfaces = useMemo(() => buildSurfaceShapes(topology), [topology])
  const editReferences = useEditReferences()
  const mode: TopologyMode = activeFeatureId !== undefined ? (isEditing ? 'editing' : 'inactive') : 'view'
  return (
    <>
      {surfaces.map(s => (
        <SurfaceMesh
          key={s.query}
          shape={s.shape}
          query={s.query}
          mode={mode}
          buildable={s.buildable}
          editReferences={editReferences}
        />
      ))}
    </>
  )
}
