import { useMemo } from 'react'
import { OverlayHtml } from '@/components/Geometry3D/OverlayHtml'
import { COLOR_PREVIEW_EDGE } from '@/components/Geometry3D/constants'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'

/** The edge flange editor's start-end markers: each picked edge's start vertex
 *  under the panel outline rule (computed by the solve), shown only while that
 *  flange's editor is open. The preview wire colour marks them without adding a
 *  new palette entry. */
export function FlangeStartMarkers() {
  const editingFeatureId = useEditorState(s => s.editingFeatureId)
  const features = usePartEditorStore(s => s.features)
  const solveResults = usePartEditorStore(s => s.solveResults)
  const markers = useMemo(() => {
    if (editingFeatureId === null) return []
    const feature = features.find(candidate => candidate.id === editingFeatureId)
    if (feature?.kind !== 'sheet_edge_flange') return []
    const result = solveResults?.[editingFeatureId] as { edge_starts?: [number, number, number][] } | undefined
    return result?.edge_starts ?? []
  }, [editingFeatureId, features, solveResults])

  if (markers.length === 0) return null
  return (
    <>
      {markers.map((point, index) => (
        <OverlayHtml
          key={`${point[0]}:${point[1]}:${point[2]}:${index}`}
          position={point}
          center
          zIndexRange={[100, 0]}
          style={{ pointerEvents: 'none' }}
        >
          <span
            className="flange-start-marker"
            style={{ color: COLOR_PREVIEW_EDGE, fontSize: 12, fontWeight: 600, lineHeight: 1 }}
          >
            S
          </span>
        </OverlayHtml>
      ))}
    </>
  )
}
