import { useMemo } from 'react'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { resolveDimension } from '@/registry'
import { parseTarget } from '@/utils/yamlMutations/helpers'
import { computeConstraintRender } from '@/utils/geometry/geometryMapping'
import { computeNaturalDimensionValue, computeAnchorRelativePos } from '@/utils/geometry/dimensionNaturalValue'
import { placedDimensionStyle, placedDimensionTargets } from '@/utils/geometry/dimensionPlacementRegion'
import type {
  PartConstraint, PlaneTransform, Sketch,
} from '@/types/cad'
import { LinearDimension } from './Linear'
import { RadiusDimension, DiameterDimension } from './Radial'
import { AngleDimension } from './Angle'

const DEFAULT_DIM_OFFSET = 10

/**
 * Sticky-placement preview. While the dimension tool has at least one pick and
 * a cursor world position is available, render a ghost dim using the same
 * renderer the eventual constraint will use. Reuses computeConstraintRender to
 * synthesise the dim's render shape; passes `interaction=undefined` so the
 * label hit area is not registered into the ID layer (non-pickable preview).
 */
export function DimensionPreview({
  featureId, activeFeatureId, sketch, planeTransform,
}: {
  featureId: string
  activeFeatureId?: string
  sketch: Sketch
  planeTransform?: PlaneTransform
}) {
  const activeTool = useSketchEditorStore(s => s.activeTool)
  const dimensionPicks = useSketchEditorStore(s => s.dimensionPicks)
  const cursorWorld = useSketchEditorStore(s => s.dimensionCursorWorld)
  // The active sketch's document origin in its local frame, published by
  // Geometry3D while editing; the origin operand of a dim is placed by it.
  const originLocal = useSketchEditorStore(s => s.activeOriginLocal)

  // Resolve memo. Recomputes whenever picks / cursor / sketch change.
  const synth = useMemo(() => {
    if (activeTool !== 'dimension') return null
    if (dimensionPicks.length === 0) return null
    const resolved = resolveDimension(dimensionPicks, sketch, featureId)
    if (!resolved) return null
    // The targets, kind and style the click would insert here, through the
    // helpers finalizeDimensionPlacement uses, so the ghost never shows another one.
    const targets = placedDimensionTargets(resolved.constraintKind, dimensionPicks)
    const { kind, linearAxis, problem } = placedDimensionStyle(
      resolved.constraintKind, targets, sketch, featureId, cursorWorld, originLocal,
    )
    if (problem !== undefined) return null

    const value = computeNaturalDimensionValue(kind, targets, sketch, featureId, originLocal) ?? 0

    // Build a fake PartConstraint to feed through computeConstraintRender.
    const refs = targets.map(t => parseTarget(t, featureId))
    const c: PartConstraint = { id: '__dim-preview__', kind, value }
    if (linearAxis) c.linear_axis = linearAxis
    if (kind === 'length' || kind === 'radius' || kind === 'diameter') {
      c.target = refs[0]
    } else {
      c.a = refs[0]
      c.b = refs[1]
    }

    // Anchor-relative pos so the ghost label tracks the cursor. Shares the
    // commit-time math so preview and committed dim place the label identically.
    if (cursorWorld) {
      const pos = computeAnchorRelativePos(kind, targets, sketch, featureId, cursorWorld, originLocal)
      if (pos) c.pos = pos
    }

    const render = computeConstraintRender(c, sketch, { originLocal })
    return { kind, render }
  }, [activeTool, dimensionPicks, cursorWorld, sketch, featureId, originLocal])

  if (featureId !== activeFeatureId) return null
  if (!synth) return null

  const { render } = synth
  if (render.kind === 'dim_linear') {
    return (
      <LinearDimension
        cid='__dim-preview__'
        dim={render as { kind: string; p1: [number, number]; p2: [number, number]; normal: [number, number]; value: number; pos?: [number, number] }}
        dimOffset={DEFAULT_DIM_OFFSET}
        planeTransform={planeTransform}
      />
    )
  }
  if (render.kind === 'dim_radius') {
    return <RadiusDimension cid='__dim-preview__' dim={render as { kind: string; p1: [number, number]; p2: [number, number]; value: number; pos?: [number, number] }} planeTransform={planeTransform} />
  }
  if (render.kind === 'dim_diameter') {
    return <DiameterDimension cid='__dim-preview__' dim={render as { kind: string; p1: [number, number]; p2: [number, number]; value: number; pos?: [number, number] }} planeTransform={planeTransform} />
  }
  if (render.kind === 'dim_angle') {
    return <AngleDimension cid='__dim-preview__' dim={render as { kind: string; p1: [number, number]; p2: [number, number]; p3: [number, number]; p4: [number, number]; value: number; pos?: [number, number] }} planeTransform={planeTransform} freeWedge />
  }
  return null
}
