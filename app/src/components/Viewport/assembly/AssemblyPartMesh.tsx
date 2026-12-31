// A part instance's mesh + analytic edges in the assembly scene. Deliberately
// not Part3D: that component registers face/edge/vertex ID layers from ancestry
// queries and reads sketchEditorStore, both part-editor concerns. The assembly's
// ID layers are keyed by the bundle's positional entity ids instead, and are
// registered once for the whole scene by AssemblyPickLayers.
//
// The edges are the "B-rep feeling" (tier 1): sampled from the bundle's analytic
// curves rather than pulled off the tessellation, so a hole's rim stays a circle
// at any zoom while its face is still a facetted mesh.

import { useCallback, useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { useThree, type ThreeEvent } from '@react-three/fiber'
import type { PartRenderItem } from '@/components/Viewport/partUtils'
import { buildPartGeometry, buildPartSurfaceGeometry } from '@/components/Geometry3D/partGeometry'
import { perFaceFromBundle, writeThreadAttributes } from '@/components/Geometry3D/threadShading'
import type { AssemblyThreadFaces } from '@/utils/assemblyBodies'
import { analysisMaterialName, usePartAnalysisMaterial } from '@/components/Geometry3D/partAnalysisMaterial'
import { curvatureForMesh, effectiveCurvatureRange } from '@/components/Geometry3D/curvature'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import {
  COLOR_PART_EDGE,
  COLOR_PART_EDGE_SEL,
  RENDER_ORDER_DEFAULT,
  partSurfaceLook,
} from '@/components/Geometry3D/constants'
import { assemblyPartMaterialProps, isTranslucent } from '@/components/Geometry3D/partMaterial'
import type { EdgeCurve } from '@/kernel/partBundle'
import { buildCurveSegments } from '@/utils/edgeSampling'
import type { Vec3 } from '@/utils/transform3d'
import SectionCap from '@/components/Geometry3D/SectionCap'
import { getSectionClipPlaneList, isPointClipped } from '@/viewport/sectionClipping'
import { useSectionActive } from '@/viewport/useSection'

interface AssemblyPartMeshProps {
  item: PartRenderItem
  curves: EdgeCurve[]
  selected: boolean
  // A mate reference slot is armed, so a click aims rather than grabs.
  aiming: boolean
  onGrab: (point: Vec3, event: ThreeEvent<PointerEvent>) => void
  // The viewer's Shading and Edges rows, shared by both editors. A hidden mesh
  // is not mounted, so it can neither be drawn nor grabbed: the assembly's grab
  // is an R3F raycast on the mesh, not the ID buffer.
  showFaces?: boolean
  showEdges?: boolean
  // Stable position across the whole assembly render list; owns this body's
  // section cap render-order band.
  capBand?: number
  // The body's tapped bore faces in its solved pose, for the thread shading.
  // Stable identity per solve, like `curves`.
  threads?: AssemblyThreadFaces
}

export default function AssemblyPartMesh({ item, curves, selected, aiming, onGrab, showFaces = true, showEdges = true, capBand = 0, threads }: AssemblyPartMeshProps) {
  const curvature = useViewOptionsStore(s => s.curvature)
  const curvatureKind = useViewOptionsStore(s => s.curvature_kind)
  const curvatureManualRange = useViewOptionsStore(s => s.curvature_range)
  const curvatureAutoRange = useViewOptionsStore(s => s.curvatureAutoRange)
  const curvatureActive = showFaces && curvature

  // Null for a body with no tapped bore (the common case). Written once per
  // mesh or thread change, from the posed bundle list: the faces were matched by
  // UUID when the bundle was built, never by looking at the geometry here.
  const threadAttributes = useMemo(() => {
    if (!threads || threads.threads.length === 0) return null
    const { positions, indices } = buildPartGeometry(item.mesh)
    const faceCount = threads.threads.reduce((n, t) => Math.max(n, t.face + 1), 0)
    return writeThreadAttributes(positions, indices, threads.faceIds, perFaceFromBundle(faceCount, threads.threads))
  }, [item.mesh, threads])

  const geometry = useMemo(() => {
    const g = buildPartSurfaceGeometry(item.mesh)
    if (curvatureActive) {
      g.setAttribute('aCurvature', new THREE.BufferAttribute(curvatureForMesh(item.mesh).values, 2))
    }
    if (threadAttributes !== null) {
      g.setAttribute('aThreadCoord', new THREE.BufferAttribute(threadAttributes.coord, 4))
      g.setAttribute('aThreadAxis', new THREE.BufferAttribute(threadAttributes.axis, 3))
      g.setAttribute('aMark', new THREE.BufferAttribute(threadAttributes.mark, 2))
    }
    return g
  }, [item.mesh, curvatureActive, threadAttributes])

  useEffect(() => () => geometry.dispose(), [geometry])

  const edgeGeometry = useMemo(() => {
    const pts = buildCurveSegments(curves)
    if (pts.length === 0) return null
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pts, 3))
    return g
  }, [curves])

  useEffect(() => () => edgeGeometry?.dispose(), [edgeGeometry])

  // The assembly has no vertex-colour highlight (selection is the overlay
  // below), so the zebra program does not reference vColor.
  const zebra = useViewOptionsStore(s => s.zebra)
  const zebraStripes = useViewOptionsStore(s => s.zebra_stripes)
  const analysisMode = !showFaces ? 'none' : curvature ? 'curvature' : zebra ? 'zebra' : 'none'
  const materialRef = useRef<THREE.MeshPhysicalMaterial | null>(null)
  const sectionActive = useSectionActive()
  // The part's own look (its part document, or its STEP file's colour), read by
  // the same rule the part editor uses: a selection takes over the colour and
  // leaves the rest of the material.
  const surface = partSurfaceLook({ ...item.look, selected })
  const translucent = isTranslucent(surface)
  const faceColor = surface.color
  const invalidate = useThree(s => s.invalidate)
  const lastThreads = useRef<typeof threadAttributes | undefined>(undefined)
  useEffect(() => {
    if (lastThreads.current !== undefined && lastThreads.current !== threadAttributes) invalidate()
    lastThreads.current = threadAttributes
  }, [threadAttributes, invalidate])
  const { attachMaterial } = usePartAnalysisMaterial({
    mode: analysisMode,
    mixVertexColor: false,
    baseColor: faceColor,
    zebraStripes,
    curvatureKind,
    curvatureRange: effectiveCurvatureRange(curvatureManualRange, curvatureAutoRange),
    threaded: threadAttributes !== null,
    finish: surface.finish,
    mmPerUnit: 1,
    transparent: translucent,
  }, invalidate)
  // One callback feeds both: the analysis install follows every attached
  // instance, and the recompile below needs the current one.
  const setMaterial = useCallback((material: THREE.MeshPhysicalMaterial | null) => {
    materialRef.current = material
    attachMaterial(material)
  }, [attachMaterial])

  // three compiles "this material is opaque" into the program and does not look
  // again when only `transparent` changes. The part editor gets its recompile
  // from drawing both sides of a translucent body; one side needs it asked for,
  // or a part that turns see-through while mounted would stay solid.
  useEffect(() => {
    if (materialRef.current) materialRef.current.needsUpdate = true
  }, [translucent])

  return (
    <>
      {showFaces && (
        <mesh
          geometry={geometry}
          visible={item.visible}
          userData={{ fitBounds: true, orbitPivot: true }}
          onPointerDown={(e) => {
            if (e.button !== 0) return
            // A grab is a CPU raycast against the full mesh, so it still sees
            // the half the section removed. Discard that hit rather than grab a
            // part through its own cut face.
            if (isPointClipped(e.point)) return
            // Any click while a mate or section chip is armed aims instead of
            // grabbing (AssemblyViewport resolves the pick off the ID buffer).
            // Grabbing the part on the same gesture would drag it away from the
            // anchor the user was pointing at.
            if (aiming) return
            e.stopPropagation()
            onGrab([e.point.x, e.point.y, e.point.z], e)
          }}
        >
          <meshPhysicalMaterial
            ref={setMaterial}
            {...assemblyPartMaterialProps(surface)}
            name={analysisMaterialName(analysisMode)}
            // The raycaster obeys the material side too. With a section on, the
            // visible kept surface can be the body's back face, so a plain
            // FrontSide material would make the part ungrabbable through the
            // cut. DoubleSide keeps the grab working; the opaque look is the
            // same for a closed solid. A translucent part then shows its far
            // walls too, as in the part editor.
            side={sectionActive ? THREE.DoubleSide : THREE.FrontSide}
            clippingPlanes={sectionActive ? getSectionClipPlaneList() : null}
          />
        </mesh>
      )}

      {showEdges && edgeGeometry && (
        <lineSegments geometry={edgeGeometry} visible={item.visible} renderOrder={RENDER_ORDER_DEFAULT}>
          <lineBasicMaterial
            color={selected ? COLOR_PART_EDGE_SEL : COLOR_PART_EDGE}
            clippingPlanes={sectionActive ? getSectionClipPlaneList() : null}
          />
        </lineSegments>
      )}

      {showFaces && sectionActive && item.visible && (
        <SectionCap
          geometry={geometry}
          color={faceColor}
          enabled
          band={capBand}
          invalidate={invalidate}
        />
      )}
    </>
  )
}
