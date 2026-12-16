// Draws the assembly's B-rep selection, hover, and the persistent mate-reference
// layer. The viewport keeps selection in plain selector mode, but writes a hover
// entity in aiming mode too, so the face or edge the anchor orbs came from is
// highlighted there as well. A mate whose editor is open additionally names its
// two refs as `mateRefsA` and `mateRefsB`: reference A draws in the selected
// colour and reference B in the violet-blue COLOR_MATE_REF_B, in every mode,
// because they are committed picks rather than the candidate under the cursor.
// The pick bodies arrive at the DRAWN pose (the solved pose plus the live
// drag/settling offset the viewport already applied), so the highlight follows a
// settle instead of hanging at the last baked pose. This component only turns
// their Float32Arrays into three.js buffers and picks the highlight colours:
// the part editor's selection hue (pink while an editor is open, orange
// outside), COLOR_MATE_REF_B and COLOR_HOVER, so the two editors read the same.

import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import {
  COLOR_HOVER, COLOR_MATE_REF_B, RENDER_ORDER_HIGHLIGHT, EDGE_HIGHLIGHT_LINE_WIDTH,
} from '@/components/Geometry3D/constants'
import { useAssemblySelectionColor } from '@/components/Viewport/assembly/assemblySelectionColor'
import { useMarkColor } from '@/components/Viewport/markColor'
import { AssemblySelectionIndex } from '@/utils/assemblySelectionGeometry'
import { getSectionClipPlaneList } from '@/viewport/sectionClipping'
import { useSectionActive } from '@/viewport/useSection'
import type { AssemblyPickPart } from '@/utils/assemblyPick'
import type { Vec3 } from '@/utils/transform3d'

interface Props {
  pickParts: readonly AssemblyPickPart[]
  selection: ReadonlySet<string>
  hovered: string | null
  /** Entity keys to draw in the hover colour alongside `hovered`, e.g. a mate
   *  selected in the feature tree highlighting the geometry it references. */
  mateHighlighted?: ReadonlySet<string>
  /** Reference A of the open mate editor's refs. Drawn in the selected colour
   *  in every mode: a committed pick, not a hover candidate. A key that is also
   *  selected or hovered draws once, in this colour. */
  mateRefsA?: ReadonlySet<string>
  /** Reference B of the open mate editor's refs. Drawn in COLOR_MATE_REF_B, with
   *  the same fill and edge treatment as the selected colour. A key A or the
   *  selection already owns draws once, in that colour. */
  mateRefsB?: ReadonlySet<string>
}

// A no-op raycast keeps R3F from ever hitting these visual-only overlays.
const NO_RAYCAST = () => undefined

// THREE.Points sprites rasterize as hardware squares with no shape control of
// their own. The part editor's vertex dot is a circleGeometry mesh, so this
// bakes a filled circle once and hands it to pointsMaterial as an alpha mask,
// making the batched point sprite read as a circle like the part editor's.
let vertexDotAlphaMap: THREE.Texture | null = null
// eslint-disable-next-line react-refresh/only-export-components -- non-component helper exported alongside components
export function getVertexDotAlphaMap(): THREE.Texture {
  if (vertexDotAlphaMap) return vertexDotAlphaMap
  const size = 32
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.beginPath()
    ctx.arc(size / 2, size / 2, size / 2 - 1, 0, Math.PI * 2)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
  }
  vertexDotAlphaMap = new THREE.CanvasTexture(canvas)
  return vertexDotAlphaMap
}

// Test-only escape hatch for the module-level cache, mirroring
// resetGizmoLabelFontForTest: without it, whichever test runs first would
// permanently decide what every later getVertexDotAlphaMap() call observes.
// eslint-disable-next-line react-refresh/only-export-components -- test-only non-component export kept in-module to share the module cache
export function resetVertexDotAlphaMapForTest(): void {
  vertexDotAlphaMap = null
}

function useTriMesh(positions: Float32Array): THREE.BufferGeometry | null {
  const geo = useMemo(() => {
    if (positions.length === 0) return null
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    return g
  }, [positions])
  useEffect(() => () => geo?.dispose(), [geo])
  return geo
}

function usePointsGeometry(points: readonly Vec3[]): THREE.BufferGeometry | null {
  const geo = useMemo(() => {
    if (points.length === 0) return null
    const arr = new Float32Array(points.length * 3)
    points.forEach((p, i) => { arr[i * 3] = p[0]; arr[i * 3 + 1] = p[1]; arr[i * 3 + 2] = p[2] })
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(arr, 3))
    return g
  }, [points])
  useEffect(() => () => geo?.dispose(), [geo])
  return geo
}

export default function AssemblySelectionHighlight({
  pickParts, selection, hovered, mateHighlighted, mateRefsA, mateRefsB,
}: Props) {
  const sectionActive = useSectionActive()
  const clippingPlanes = sectionActive ? getSectionClipPlaneList() : null
  // The face tint takes the selection hue as authored and stays tone mapped;
  // outlines, edges and vertex dots are marks, drawn exact (markColor).
  const selectionHue = useAssemblySelectionColor()
  const selectionMark = useMarkColor(selectionHue)
  const mateRefBMark = useMarkColor(COLOR_MATE_REF_B)
  // The index outlives the pointer: it is keyed on the pick geometry, so a hover
  // change costs only the primitives of the newly hovered entity. Rebuilding it
  // per move (what calling the one-shot helper would do) would walk every
  // entity of the assembly again on each one.
  const index = useMemo(() => new AssemblySelectionIndex(pickParts), [pickParts])
  const geometry = useMemo(
    () => index.build(selection, hovered, mateHighlighted, mateRefsA, mateRefsB),
    [index, selection, hovered, mateHighlighted, mateRefsA, mateRefsB],
  )

  const selFaces = useTriMesh(geometry.selectedFaces)
  const refBFaces = useTriMesh(geometry.mateRefBFaces)
  const hovFaces = useTriMesh(geometry.hoveredFaces)
  const selFaceBoundary = useTriMesh(geometry.selectedFaceBoundary)
  const refBFaceBoundary = useTriMesh(geometry.mateRefBFaceBoundary)
  const hovFaceBoundary = useTriMesh(geometry.hoveredFaceBoundary)
  const selEdges = useTriMesh(geometry.selectedEdges)
  const refBEdges = useTriMesh(geometry.mateRefBEdges)
  const hovEdges = useTriMesh(geometry.hoveredEdges)
  const selVerts = usePointsGeometry(geometry.selectedVertices)
  const refBVerts = usePointsGeometry(geometry.mateRefBVertices)
  const hovVerts = usePointsGeometry(geometry.hoveredVertices)

  // Picking is the ID buffer's job, never R3F raycasting: these overlays sit on
  // top and must not intercept the grab ray meant for the body beneath, nor turn
  // an empty-space click into a hit that suppresses the deselect.
  //
  // This wrapper must NOT carry a renderOrder. three.js turns a Group's
  // renderOrder into the groupOrder of everything below it, and the render-list
  // sort compares groupOrder BEFORE renderOrder, so a renderOrder here would
  // out-sort objects that are meant to draw last no matter how high their own
  // renderOrder is -- notably the collision/ID debug pass (IdDebugOverlay,
  // renderOrder 9999 at groupOrder 0), which the highlights then painted over.
  // Every child below sets RENDER_ORDER_HIGHLIGHT itself, so layering against
  // the bodies is unaffected. The part editor's Part3D root group is likewise
  // renderOrder-free, which is why part mode never had this bug.
  return (
    <group>
      {selFaces && (
        <mesh geometry={selFaces} renderOrder={RENDER_ORDER_HIGHLIGHT} raycast={NO_RAYCAST}>
          <meshBasicMaterial
            color={selectionHue}
            transparent
            opacity={0.35}
            side={THREE.DoubleSide}
            depthWrite={false}
            polygonOffset
            polygonOffsetFactor={-1}
            polygonOffsetUnits={-1}
            clippingPlanes={clippingPlanes}
          />
        </mesh>
      )}
      {refBFaces && (
        <mesh geometry={refBFaces} renderOrder={RENDER_ORDER_HIGHLIGHT} raycast={NO_RAYCAST}>
          <meshBasicMaterial
            color={COLOR_MATE_REF_B}
            transparent
            opacity={0.35}
            side={THREE.DoubleSide}
            depthWrite={false}
            polygonOffset
            polygonOffsetFactor={-1}
            polygonOffsetUnits={-1}
            clippingPlanes={clippingPlanes}
          />
        </mesh>
      )}
      {hovFaces && (
        <mesh geometry={hovFaces} renderOrder={RENDER_ORDER_HIGHLIGHT} raycast={NO_RAYCAST}>
          <meshBasicMaterial
            color={COLOR_HOVER}
            transparent
            opacity={0.2}
            side={THREE.DoubleSide}
            depthWrite={false}
            polygonOffset
            polygonOffsetFactor={-1}
            polygonOffsetUnits={-1}
            clippingPlanes={clippingPlanes}
          />
        </mesh>
      )}
      {selFaceBoundary && (
        <lineSegments geometry={selFaceBoundary} renderOrder={RENDER_ORDER_HIGHLIGHT} raycast={NO_RAYCAST}>
          <lineBasicMaterial color={selectionMark} linewidth={EDGE_HIGHLIGHT_LINE_WIDTH} depthTest={false} transparent clippingPlanes={clippingPlanes} />
        </lineSegments>
      )}
      {refBFaceBoundary && (
        <lineSegments geometry={refBFaceBoundary} renderOrder={RENDER_ORDER_HIGHLIGHT} raycast={NO_RAYCAST}>
          <lineBasicMaterial color={mateRefBMark} linewidth={EDGE_HIGHLIGHT_LINE_WIDTH} depthTest={false} transparent clippingPlanes={clippingPlanes} />
        </lineSegments>
      )}
      {hovFaceBoundary && (
        <lineSegments geometry={hovFaceBoundary} renderOrder={RENDER_ORDER_HIGHLIGHT} raycast={NO_RAYCAST}>
          <lineBasicMaterial color={COLOR_HOVER} linewidth={EDGE_HIGHLIGHT_LINE_WIDTH} depthTest={false} transparent clippingPlanes={clippingPlanes} />
        </lineSegments>
      )}
      {selEdges && (
        <lineSegments geometry={selEdges} renderOrder={RENDER_ORDER_HIGHLIGHT} raycast={NO_RAYCAST}>
          <lineBasicMaterial color={selectionMark} linewidth={EDGE_HIGHLIGHT_LINE_WIDTH} depthTest={false} transparent clippingPlanes={clippingPlanes} />
        </lineSegments>
      )}
      {refBEdges && (
        <lineSegments geometry={refBEdges} renderOrder={RENDER_ORDER_HIGHLIGHT} raycast={NO_RAYCAST}>
          <lineBasicMaterial color={mateRefBMark} linewidth={EDGE_HIGHLIGHT_LINE_WIDTH} depthTest={false} transparent clippingPlanes={clippingPlanes} />
        </lineSegments>
      )}
      {hovEdges && (
        <lineSegments geometry={hovEdges} renderOrder={RENDER_ORDER_HIGHLIGHT} raycast={NO_RAYCAST}>
          <lineBasicMaterial color={COLOR_HOVER} linewidth={EDGE_HIGHLIGHT_LINE_WIDTH} depthTest={false} transparent clippingPlanes={clippingPlanes} />
        </lineSegments>
      )}
      {selVerts && (
        <points geometry={selVerts} renderOrder={RENDER_ORDER_HIGHLIGHT} raycast={NO_RAYCAST}>
          <pointsMaterial
            color={selectionMark}
            size={9}
            sizeAttenuation={false}
            depthTest={false}
            alphaMap={getVertexDotAlphaMap()}
            transparent
            clippingPlanes={clippingPlanes}
          />
        </points>
      )}
      {refBVerts && (
        <points geometry={refBVerts} renderOrder={RENDER_ORDER_HIGHLIGHT} raycast={NO_RAYCAST}>
          <pointsMaterial
            color={mateRefBMark}
            size={9}
            sizeAttenuation={false}
            depthTest={false}
            alphaMap={getVertexDotAlphaMap()}
            transparent
            clippingPlanes={clippingPlanes}
          />
        </points>
      )}
      {hovVerts && (
        <points geometry={hovVerts} renderOrder={RENDER_ORDER_HIGHLIGHT} raycast={NO_RAYCAST}>
          <pointsMaterial
            color={COLOR_HOVER}
            size={9}
            sizeAttenuation={false}
            depthTest={false}
            alphaMap={getVertexDotAlphaMap()}
            transparent
            clippingPlanes={clippingPlanes}
          />
        </points>
      )}
    </group>
  )
}
