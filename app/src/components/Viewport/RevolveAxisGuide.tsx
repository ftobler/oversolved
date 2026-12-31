// The revolve axis guide: a thin dash-dot line drawn through the resolved
// axis while a Revolve editor is open (its solve carries the axis) or while an
// armed Axis pick hovers a candidate that resolves to one. It never registers
// a pick id, never writes state, and is mounted only in the part viewport.

import { useMemo, useRef } from 'react'
import { Line } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import type { Line2 } from 'three-stdlib'
import type { SketchData } from '@/types/cad'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useSectionStore } from '@/stores/sectionStore'
import { useMarkColor } from '@/components/Viewport/markColor'
import {
  COLOR_HOVER, COLOR_SELECTED_EDITING, entityRenderLayer,
} from '@/components/Geometry3D/constants'
import { showLinePoints } from '@/components/Geometry3D/dimensions/labelGap'
import { p2w } from '@/picking/screenSpaceScale'
import {
  collectRevolveAxisRecords,
  flattenAxisGuidePoints,
  partBounds,
  revolveAxisFromRecords,
  revolveAxisGuidePoints,
  type RevolveAxis,
} from '@/components/Viewport/revolveAxisGuide'

function worldPerPixel(camera: object | null | undefined): number | null {
  if (camera === null || camera === undefined) return null
  try {
    return p2w(camera)
  } catch {
    return null
  }
}

function axisResult(result: SketchData | undefined): RevolveAxis | null {
  const origin = result?.resolved_axis_origin
  const direction = result?.resolved_axis_direction
  if (!Array.isArray(origin) || origin.length < 3) return null
  if (!Array.isArray(direction) || direction.length < 3) return null
  const [dx, dy, dz] = direction
  const length = Math.hypot(dx, dy, dz)
  if (!Number.isFinite(length) || length <= 1e-12) return null
  const [ox, oy, oz] = origin
  if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz)) return null
  return {
    origin: [ox, oy, oz],
    direction: [dx / length, dy / length, dz / length],
  }
}

export default function RevolveAxisGuide() {
  const editingFeatureId = useEditorState(s => s.editingFeatureId)
  const activePickField = useEditorState(s => s.activePickField)
  const hoveredSelectionId = useEditorState(s => s.hoveredSelectionId)
  const features = usePartEditorStore(s => s.features)
  const solveResults = usePartEditorStore(s => s.solveResults) as Record<string, SketchData> | undefined
  const sketchFrames = usePartEditorStore(s => s.sketchFrames)
  const parts = usePartEditorStore(s => s.parts)
  const pickParts = usePartEditorStore(s => s.pickParts)
  const capturing = useSectionStore(s => s.capturing)
  const { camera } = useThree()

  const pickFeature = useMemo(
    () => activePickField === null
      ? undefined
      : features.find(feature => feature.id === activePickField.featureId),
    [activePickField, features],
  )
  const pickArmed = activePickField?.field === 'axis' && pickFeature?.kind === 'revolve'

  const records = useMemo(
    () => (pickArmed
      ? collectRevolveAxisRecords({ parts, pickParts, features, solveResults, sketchFrames })
      : null),
    [pickArmed, parts, pickParts, features, solveResults, sketchFrames],
  )
  const preview = useMemo(
    () => (records !== null && hoveredSelectionId !== null
      ? revolveAxisFromRecords(hoveredSelectionId, records)
      : null),
    [records, hoveredSelectionId],
  )

  const held = useMemo(() => {
    if (editingFeatureId === null) return null
    const feature = features.find(candidate => candidate.id === editingFeatureId)
    if (feature?.kind !== 'revolve') return null
    return axisResult(solveResults?.[editingFeatureId])
  }, [editingFeatureId, features, solveResults])

  const axis = preview ?? held
  const isPreview = preview !== null
  const bounds = useMemo(
    () => (axis === null ? null : partBounds(parts, pickParts)),
    [axis, parts, pickParts],
  )
  const heldColor = useMarkColor(COLOR_SELECTED_EDITING)
  const scale = worldPerPixel(camera)
  const points = useMemo(
    () => (axis === null || scale === null
      ? []
      : revolveAxisGuidePoints(axis, bounds, scale)),
    [axis, bounds, scale],
  )
  const lineRef = useRef<Line2>(null)
  const lastScaleRef = useRef<number | null>(scale)

  useFrame(() => {
    if (capturing || axis === null || lineRef.current === null) return
    const live = worldPerPixel(camera)
    if (live === null) return
    if (lastScaleRef.current !== null && Math.abs(lastScaleRef.current - live) <= 1e-12) return
    lastScaleRef.current = live
    showLinePoints(lineRef.current, flattenAxisGuidePoints(revolveAxisGuidePoints(axis, bounds, live)))
  })

  if (capturing || axis === null || points.length === 0) return null
  const layer = isPreview
    ? entityRenderLayer({ hovered: true })
    : entityRenderLayer({ isEditing: true })
  return (
    <Line
      ref={lineRef}
      points={points}
      segments
      color={isPreview ? COLOR_HOVER : heldColor}
      lineWidth={1}
      depthTest={layer.depthTest}
      renderOrder={layer.renderOrder}
      transparent={layer.transparent}
    />
  )
}
