import { useEffect, useMemo } from 'react'
import { useIdPipeline } from './IdPipelineContext'
import { useRegisteredPart } from './idRegistrationUtils'
import { partKeyFor, primitivePickKey } from './pickKey'
import type { EdgeData } from '@/types/cad'
import { buildEdgeSegmentGeometry, resolveEdgeQueries } from '@/components/Geometry3D/partGeometry'
import { EDGE_LAYER_NAME, REFERENCE_EDGE_LAYER_NAME } from './layerNames'
import { polylinePickables } from './probeMarks'
import { clearProbeSource, probeSourceKeys, replaceProbeSource } from './sceneProbeStore'
import { isDevBuild } from '@/kernel/isDevBuild'

/**
 * Hook used by Part3D (and the helix, through `layer: 'reference'`) to register
 * edges with an edge ID layer. No-op when the body has no edges.
 *
 * Edges are flattened to line segments using the same helper that produces
 * the visible LineSegments geometry, so the ID-buffer ribbons sit exactly
 * where the user sees the edges. Positions and segment map come from ONE
 * traversal (buildEdgeSegmentGeometry), so a skipped edge can never shift
 * every later segment onto the wrong edge query. A hidden seam is skipped by
 * the same set the drawn buffer uses, so the two cannot disagree about it.
 *
 * The probe publishes each edge's polyline from that same segment soup, in dev
 * builds only; the aim point a caller presses is its arc-length midpoint (see
 * `probeAimPoint`).
 */
export function useEdgeIdRegistration(params: {
  featureId: string
  partId: string
  edges: EdgeData[] | undefined
  edgeQueries: ReadonlyArray<string> | undefined
  enabled?: boolean
  // The body's sparse seam indices (BodyResult.hidden_edges): not drawn, so not
  // registered either, or a wireframe nobody sees would keep blocking clicks.
  hiddenEdges?: ReadonlySet<number>
  // Reference curves register beside the B-rep edges but on a layer the section
  // does not clip, matching how they are drawn.
  layer?: 'edge' | 'reference'
}): void {
  const pipeline = useIdPipeline()
  const { featureId, partId, edges, edgeQueries, enabled = true, hiddenEdges, layer = 'edge' } = params
  const partKey = partKeyFor(featureId, partId)
  const layerName = layer === 'reference' ? REFERENCE_EDGE_LAYER_NAME : EDGE_LAYER_NAME

  // One traversal, shared by the layer registration and the probe: the padded
  // query list Part3D's edge HighlightIndex counts from (so a tail edge the
  // kernel left unnamed picks where it highlights) and the segment buffer plus
  // its per-segment edge map.
  const parts = useMemo(() => {
    if (!enabled) return null
    if (!edges || edges.length === 0) return null
    const resolvedQueries = resolveEdgeQueries(edges, edgeQueries, partId)
    if (!resolvedQueries) return null
    const { positions: segmentPositions, segmentToEdge } = buildEdgeSegmentGeometry(edges, hiddenEdges)
    if (segmentPositions.length === 0) return null
    // Drift assert: positions and map come from one traversal, so any future
    // refactor that lets them disagree must fail here, not as silent
    // misattributed picks downstream (6 floats per segment).
    if (segmentToEdge.length * 6 !== segmentPositions.length) {
      throw new Error(
        `useEdgeIdRegistration: segmentToEdge length ${segmentToEdge.length} does not match `
        + `${segmentPositions.length / 6} built segments for ${partKey}`,
      )
    }
    return { resolvedQueries, segmentPositions, segmentToEdge }
  }, [enabled, edges, edgeQueries, partId, hiddenEdges, partKey])

  useEffect(() => {
    if (!parts) return
    if (!isDevBuild()) return
    const probeKey = layer === 'reference'
      ? probeSourceKeys.referenceEdge(partKey)
      : probeSourceKeys.edge(partKey)
    replaceProbeSource(probeKey, polylinePickables(
      layerName, parts.resolvedQueries, parts.segmentPositions, parts.segmentToEdge,
      { pickKeyFor: index => primitivePickKey(partKey, index, layerName) },
    ))
    return () => clearProbeSource(probeKey)
  }, [parts, partKey, layer, layerName])

  useRegisteredPart(pipeline, enabled, partKey,
    (p) => {
      if (!parts) return false
      const target = layer === 'reference' ? p.referenceEdgeLayer : p.edgeLayer
      try {
        target.registerPart({
          partKey,
          segmentPositions: parts.segmentPositions,
          segmentToEdge: parts.segmentToEdge,
          edgeQueries: parts.resolvedQueries,
          perPrimitivePickKeys: true,
        })
        return true
      } catch (err) {
        if (isDevBuild()) console.warn('Edge ID registration failed; continuing without edge picking for this body', { bodyKey: partKey, err })
        return false
      }
    },
    (p) => (layer === 'reference' ? p.referenceEdgeLayer : p.edgeLayer).unregisterPart(partKey),
    [parts, layer],
  )
}
