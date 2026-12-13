import { useEffect, useMemo } from 'react'
import { useIdPipeline } from './IdPipelineContext'
import { useRegisteredPart } from './idRegistrationUtils'
import { partKeyFor, primitivePickKey } from './pickKey'
import { resolveVertexQueries } from '@/components/Geometry3D/partGeometry'
import { VERTEX_LAYER_NAME } from './layerNames'
import { pointPickables } from './probeMarks'
import { clearProbeSource, probeSourceKeys, replaceProbeSource } from './sceneProbeStore'
import { isDevBuild } from '@/kernel/isDevBuild'

/**
 * Hook used by Part3D to register a body's vertices with the vertex ID
 * layer. No-op when the body has no vertices.
 *
 * The probe publishes the same points, skipping the hidden seam vertices the
 * layer skips, in dev builds only.
 */
export function useVertexIdRegistration(params: {
  featureId: string
  partId: string
  vertices: ReadonlyArray<[number, number, number]> | undefined
  vertexQueries: ReadonlyArray<string> | undefined
  enabled?: boolean
  // The body's sparse seam-vertex indices (BodyResult.hidden_vertices): not
  // drawn, so not pickable. Skipping the write keeps every other vertex's pick
  // id at its own index, the perPrimitivePickKeys contract.
  hiddenVertices?: ReadonlySet<number>
}): void {
  const pipeline = useIdPipeline()
  const { featureId, partId, vertices, vertexQueries, enabled = true, hiddenVertices } = params
  const partKey = partKeyFor(featureId, partId)

  // The padded query list Part3D's vertex HighlightIndex counts from, so a
  // vertex the kernel left unnamed picks where it highlights.
  const resolvedQueries = useMemo(
    () => (enabled && vertices ? resolveVertexQueries(vertices, vertexQueries, partId) : null),
    [enabled, vertices, vertexQueries, partId],
  )

  useEffect(() => {
    if (!resolvedQueries || !vertices || vertices.length === 0) return
    if (!isDevBuild()) return
    const probeKey = probeSourceKeys.vertex(partKey)
    replaceProbeSource(probeKey, pointPickables(VERTEX_LAYER_NAME, vertices, resolvedQueries, {
      hiddenIndices: hiddenVertices,
      pickKeyFor: index => primitivePickKey(partKey, index, VERTEX_LAYER_NAME),
    }))
    return () => clearProbeSource(probeKey)
  }, [vertices, resolvedQueries, hiddenVertices, partKey])

  useRegisteredPart(pipeline, enabled, partKey,
    (p) => {
      if (!vertices || vertices.length === 0) return false
      if (!resolvedQueries) return false
      try {
        p.vertexLayer.registerPart({
          partKey, vertices, vertexQueries: resolvedQueries, perPrimitivePickKeys: true,
          hiddenIndices: hiddenVertices,
        })
        return true
      } catch (err) {
        if (isDevBuild()) console.warn('Vertex ID registration failed; continuing without vertex picking for this body', { bodyKey: partKey, err })
        return false
      }
    },
    (p) => p.vertexLayer.unregisterPart(partKey),
    [vertices, resolvedQueries, hiddenVertices],
  )
}
