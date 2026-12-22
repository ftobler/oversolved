import { useCallback, useMemo } from 'react'
import SectionPlaneHandle from '@/components/Viewport/SectionPlaneHandle'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { sectionOutlineBounds, type SectionFrame } from '@/viewport/sectionPlane'

/** The section gizmo on the part editor's stores. Its own component so a hover
 *  re-renders the gizmo and not the viewport around it. */
export default function PartSectionHandle({ frame }: { frame: SectionFrame | null }) {
  const parts = usePartEditorStore(s => s.parts)
  const visibleParts = usePartEditorStore(s => s.visibleParts)
  const hoveredKey = useSketchEditorStore(s => s.hoveredSelectionId)

  // The model's extent is a fact about the bodies, not about the plane, so it
  // is measured once per body change. An offset drag or a tilt only re-projects
  // these eight corners and never walks a vertex list.
  const modelBounds = useMemo(
    () => sectionOutlineBounds({ parts, visibleParts }),
    [parts, visibleParts],
  )
  const onPressChange = useCallback((down: boolean) => {
    useSketchEditorStore.getState().setIsPointerDown(down)
  }, [])

  return (
    <SectionPlaneHandle
      frame={frame}
      modelBounds={modelBounds}
      hoveredKey={hoveredKey}
      onPressChange={onPressChange}
    />
  )
}
