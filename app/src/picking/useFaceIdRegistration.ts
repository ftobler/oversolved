import { useEffect, useMemo } from 'react'
import { useIdPipeline } from './IdPipelineContext'
import { useRegisteredPart } from './idRegistrationUtils'
import { partKeyFor, primitivePickKey } from './pickKey'
import type { Mesh3D } from '@/types/cad'
import { buildPartGeometry, faceCount, toNonIndexedPositions, resolveFaceQueries } from '@/components/Geometry3D/partGeometry'
import { FACE_LAYER_NAME } from './layerNames'
import { facePickables } from './probeMarks'
import { clearProbeSource, probeSourceKeys, replaceProbeSource } from './sceneProbeStore'
import { isDevBuild } from '@/kernel/isDevBuild'

/**
 * Hook used by Part3D to register a body's per-face geometry with the
 * face ID layer. No-op when:
 *   - the mesh lacks stable face queries (no triangle_to_face / face_queries)
 *
 * The registration mirrors the visible geometry's non-indexed triangle
 * layout so each triangle's ID-buffer color is one face's packed ID.
 *
 * The probe publishes one aim point per drawable face from the same triangle
 * soup (see `facePickables`), in dev builds only: the probe is an inspection
 * affordance and production pays nothing for it.
 */
export function useFaceIdRegistration(params: {
  featureId: string
  partId: string
  mesh: Mesh3D
  enabled?: boolean
}): void {
  const pipeline = useIdPipeline()
  const { featureId, partId, mesh, enabled = true } = params
  const partKey = partKeyFor(featureId, partId)

  // The one triangle soup both consumers read: the register callback hands it
  // to the layer and the probe effect derives its marks from it, so the probe
  // can never describe geometry the ID pixels were not drawn from. Built once
  // per (mesh, body) rather than once per consumer.
  const parts = useMemo(() => {
    if (!enabled) return null
    // The padded query list Part3D's face HighlightIndex counts from, so the
    // ID-layer index space matches: a tail face with only a topo fallback is
    // pickable exactly when it is highlightable. Null (no face_queries, or
    // triangle_to_face missing or too short) leaves face picking unregistered
    // so it matches Part3D's legacy per-triangle highlight path for that mesh.
    const faceQueries = resolveFaceQueries(mesh, partId)
    if (!faceQueries) return null
    const { triangle_to_face } = mesh
    if (!triangle_to_face) return null
    const numTris = faceCount(mesh.faces)
    if (numTris === 0) return null
    const { positions, indices } = buildPartGeometry(mesh)
    const nonIndexed = toNonIndexedPositions(positions, indices)
    const tri2face = triangle_to_face instanceof Uint32Array
      ? triangle_to_face
      : Uint32Array.from(triangle_to_face)
    return { faceQueries, tri2face, nonIndexed }
  }, [enabled, mesh, partId])

  useEffect(() => {
    if (!parts) return
    if (!isDevBuild()) return
    const probeKey = probeSourceKeys.face(partKey)
    replaceProbeSource(probeKey, facePickables(
      FACE_LAYER_NAME, parts.nonIndexed, parts.tri2face, parts.faceQueries,
      { pickKeyFor: index => primitivePickKey(partKey, index, FACE_LAYER_NAME) },
    ))
    return () => clearProbeSource(probeKey)
  }, [parts, partKey])

  useRegisteredPart(pipeline, enabled, partKey,
    (p) => {
      if (!parts) return false
      try {
        p.faceLayer.registerPart({
          partKey,
          positions: parts.nonIndexed,
          triangleToFace: parts.tri2face,
          faceQueries: parts.faceQueries,
          perPrimitivePickKeys: true,
        })
        return true
      } catch (err) {
        if (isDevBuild()) console.warn('Face ID registration failed; continuing without face picking for this body', { bodyKey: partKey, err })
        return false
      }
    },
    (p) => p.faceLayer.unregisterPart(partKey),
    [parts],
  )
}
