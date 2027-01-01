import { Line } from '@react-three/drei'
import type { Sketch, Entity, LineSegment, Circle, Arc, PointEntity, Ellipse, Spline, FitSpline } from '@/types/cad'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { sampleArc, sampleArcCCW, sampleEllipse, sampleBezier, pointTo3D, allFinite } from '@/utils/geometry/sketchHelpers'
import { DashedLine } from '@/components/Geometry3D/dimensions'
import { fitSplinePolyline } from '@/utils/geometry/fitSpline'
import { COLOR_HOVER, COLOR_HINT, COLOR_CONSTRAINT_HOVER, CONSTRUCTION_DASH_PX, entityRenderLayer, highlightState } from '@/components/Geometry3D/constants'
import { usePartSelectionColor } from '@/components/Geometry3D/partSelectionColor'
import { useMarkColor } from '@/components/Viewport/markColor'
import { useHintedFeatureIds } from '@/hooks/useRelationHint'
import { useEditReferences } from '@/components/editors/useEditReferences'

interface EntityItemProps {
  entity: Entity
  entityId: string
  featureId: string
  baseColor: string
  lineWidth?: number
  isEditing?: boolean
  hinted?: boolean
  // The open feature's held picks, highlighted like a selection.
  editReferences?: ReadonlySet<string>
}

export function EntityItem({ entity, entityId, featureId, baseColor, lineWidth = 1, isEditing = false, hinted = false, editReferences }: EntityItemProps) {
  const entId = `entity:${featureId}:${entityId}`

  // Store reads for selection display and hover.
  const constraintHovered = useSketchEditorStore(s => s.hoveredConstraintEntityIds.has(entityId))
  const hoveredSelectionId = useSketchEditorStore(s => s.hoveredSelectionId)
  const normalSelection = useSketchEditorStore(s => s.normalSelection)
  const selected = normalSelection.has(entId) || editReferences?.has(entId) === true

  // Hover state is driven by the ID-buffer dispatcher.
  const hovered = hoveredSelectionId === entId

  const e = entity
  const construction = 'construction' in e && e.construction
  const state = highlightState(selected, hovered, hinted)
  const selectedColor = useMarkColor(usePartSelectionColor())
  // The constraint-hover pink is the tile fill's mutation token, resolved
  // through the same inverse as the selection mark so the tile and this line
  // read as one screen colour rather than one tone-mapped and one not.
  const constraintHoverColor = useMarkColor(COLOR_CONSTRAINT_HOVER)
  const color = state === 'selected' ? selectedColor
    : state === 'hovered' ? COLOR_HOVER
    : constraintHovered ? constraintHoverColor
    : state === 'hinted' ? COLOR_HINT
    : baseColor
  const lw = hovered ? lineWidth + 1 : lineWidth
  // Single z-ordering decision for this entity. Explicit values (never undefined)
  // so hover/select/deselect each fully reset the layer instead of sticking.
  const { depthTest, renderOrder, transparent } = entityRenderLayer({ isEditing, selected, hovered, hinted })

  if ('start' in e && 'end' in e && 'radius' in e) {
    const arc = e as Arc
    if (!allFinite(arc.center[0], arc.center[1], arc.radius, arc.angle_start, arc.angle_end)) return null
    const pts = sampleArcCCW(arc.center[0], arc.center[1], arc.radius, arc.angle_start, arc.angle_end)
    return (
      <group>
        {construction
          ? <DashedLine points={pts} color={color} lineWidth={lw} dashPx={CONSTRUCTION_DASH_PX} depthTest={depthTest} transparent={transparent} renderOrder={renderOrder} />
          : <Line points={pts} color={color} lineWidth={lw} depthTest={depthTest} transparent={transparent} renderOrder={renderOrder} />}
      </group>
    )
  } else if ('start' in e) {
    const line = e as LineSegment
    const start3 = pointTo3D(line.start)
    const end3 = pointTo3D(line.end)
    if (!start3 || !end3) return null
    const pts: [number, number, number][] = [start3, end3]
    return (
      <group>
        {construction
          ? <DashedLine points={pts} color={color} lineWidth={lw} dashPx={CONSTRUCTION_DASH_PX} depthTest={depthTest} transparent={transparent} renderOrder={renderOrder} />
          : <Line points={pts} color={color} lineWidth={lw} depthTest={depthTest} transparent={transparent} renderOrder={renderOrder} />}
      </group>
    )
  } else if ('x' in e) {
    const pt = e as PointEntity
    if (!allFinite(pt.x, pt.y)) return null
    // A point entity is drawn by SketchVertexDots; the line layer owns curves only.
    return null
  } else if ('a' in e) {
    const el = e as Ellipse
    if (!allFinite(el.center[0], el.center[1], el.a, el.b, el.theta)) return null
    const pts = sampleEllipse(el.center[0], el.center[1], el.a, el.b, el.theta)
    return (
      <group>
        {construction
          ? <DashedLine points={pts} color={color} lineWidth={lw} dashPx={CONSTRUCTION_DASH_PX} depthTest={depthTest} transparent={transparent} renderOrder={renderOrder} />
          : <Line points={pts} color={color} lineWidth={lw} depthTest={depthTest} transparent={transparent} renderOrder={renderOrder} />}
      </group>
    )
  } else if ('points' in e) {
    const fs = e as FitSpline
    if (fs.points.length < 2 || !fs.points.every(p => allFinite(p[0], p[1]))) return null
    const flat = fitSplinePolyline(fs.points, fs.handleStart, fs.handleEnd)
    if (flat.length < 2) return null
    const pts = flat.map(p => [p[0], p[1], 0] as [number, number, number])
    const handleLine = (from: [number, number], to: [number, number]) =>
      construction
        ? <DashedLine points={[[from[0], from[1], 0], [to[0], to[1], 0]]} color={color} lineWidth={1} dashPx={CONSTRUCTION_DASH_PX} depthTest={depthTest} transparent={transparent} renderOrder={renderOrder} />
        : <Line points={[[from[0], from[1], 0], [to[0], to[1], 0]]} color={color} lineWidth={1} depthTest={depthTest} transparent={transparent} renderOrder={renderOrder} />
    return (
      <group>
        {construction
          ? <DashedLine points={pts} color={color} lineWidth={lw} dashPx={CONSTRUCTION_DASH_PX} depthTest={depthTest} transparent={transparent} renderOrder={renderOrder} />
          : <Line points={pts} color={color} lineWidth={lw} depthTest={depthTest} transparent={transparent} renderOrder={renderOrder} />}
        {fs.handleStart ? handleLine(fs.points[0], fs.handleStart) : null}
        {fs.handleEnd ? handleLine(fs.points[fs.points.length - 1], fs.handleEnd) : null}
      </group>
    )
  } else if ('p1' in e) {
    const sp = e as Spline
    if (!allFinite(sp.p1[0], sp.p1[1], sp.p2[0], sp.p2[1], sp.p3[0], sp.p3[1], sp.p4[0], sp.p4[1])) return null
    const pts = sampleBezier(sp.p1, sp.p2, sp.p3, sp.p4)
    return (
      <group>
        {construction
          ? <DashedLine points={pts} color={color} lineWidth={lw} dashPx={CONSTRUCTION_DASH_PX} depthTest={depthTest} transparent={transparent} renderOrder={renderOrder} />
          : <Line points={pts} color={color} lineWidth={lw} depthTest={depthTest} transparent={transparent} renderOrder={renderOrder} />}
      </group>
    )
  } else {
    const circ = e as Circle
    if (!allFinite(circ.center[0], circ.center[1], circ.radius)) return null
    const pts = sampleArc(circ.center[0], circ.center[1], circ.radius, 0, 0)
    return (
      <group>
        {construction
          ? <DashedLine points={pts} color={color} lineWidth={lw} dashPx={CONSTRUCTION_DASH_PX} depthTest={depthTest} transparent={transparent} renderOrder={renderOrder} />
          : <Line points={pts} color={color} lineWidth={lw} depthTest={depthTest} transparent={transparent} renderOrder={renderOrder} />}
      </group>
    )
  }
}

interface EntityLinesProps {
  sketch: Sketch
  featureId: string
  color: string | ((entityId: string) => string)
  lineWidth?: number
  isEditing?: boolean
}

export function EntityLines({ sketch, featureId, color, lineWidth = 1, isEditing = false }: EntityLinesProps) {
  const getColor = typeof color === 'function' ? color : () => color
  // A consumed sketch never enters the relation viewport set (the consumed-
  // sketch relation is tree-only), so a selected consumer leaves these lines
  // with the ordinary look rather than the hint colour. One hook read, one
  // boolean for every entity of the sketch.
  const hinted = useHintedFeatureIds().has(featureId)
  // The open feature's held picks ride selection highlighting too, so a hole's
  // location or an extrude's profile stays lit while its editor is open.
  const editReferences = useEditReferences()
  return (
    <>
      {Object.entries(sketch)
        .map(([id, entity]) => (
          <EntityItem key={id} entity={entity as Entity} entityId={id} featureId={featureId} baseColor={getColor(id)} lineWidth={lineWidth} isEditing={isEditing} editReferences={editReferences} hinted={hinted} />
        ))}
    </>
  )
}
