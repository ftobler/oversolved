import { useCallback, useMemo, useRef } from 'react'
import { Line } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import type { Camera, Matrix4 } from 'three'
import type { Line2 } from 'three-stdlib'
import { getSketchCallback } from '@/stores/sketchEditorStore'
import { dimensionLabelText } from '@/utils/geometry/dimensionMeasure'
import { angleDimensionSign } from '@/utils/geometry/dimensionNaturalValue'
import { sampleArc } from '@/utils/geometry/sketchHelpers'
import { dimensionRenderLayer } from '@/components/Geometry3D/constants'
import { buildPlaneMatrix } from '@/picking/idRegistrationUtils'
import { Arrowhead, ArrowTail, ExtensionLine } from './primitives'
import { useDimInteraction, useActiveLabelDrag, useDimLabelPointerDown, useDimLabelRegistration } from './useDimInteraction'
import { DimensionLabel } from './DimensionLabel'
import { hideLine, LABEL_GAP_PADDING_PX, showLinePoints, useMeasuredLabelText } from './labelGap'
import { projectToScreenPx } from './labelScreenAngle'
import type { DimInteraction } from './useDimInteraction'
import { computeAngleDimension } from '@/utils/geometry/angleDimensionLogic'
import { arcLabelGap, radialWitnessStart as computeRadialWitnessStart } from '@/utils/geometry/dimensionRenderLayout'
import type { ArcRange } from '@/utils/geometry/dimensionRenderLayout'
import type { PlaneTransform } from '@/types/cad'

const DEG = Math.PI / 180

// The label's projected centre and one projected arc sample, reused every
// frame: this runs in useFrame and must not allocate. Frame callbacks complete
// one at a time, so two dimensions cannot interleave their use of them.
const labelScreen = { x: 0, y: 0 }
const arcScreen = { x: 0, y: 0 }

// An orbit moves the camera every frame, and the cut depends on it. Snapshot
// both matrices (the same ones the projection reads) so an idle frame rewrites
// nothing: many camera moves leave the label's projected centre in place yet
// still swing the arc. NaN in the initial snapshot forces the first pass.
function cameraMoved(camera: Camera, snapshot: number[]): boolean {
  const inverse = camera.matrixWorldInverse.elements
  const projection = camera.projectionMatrix.elements
  let moved = false
  for (let i = 0; i < 16; i++) {
    if (snapshot[i] !== inverse[i]) { snapshot[i] = inverse[i]; moved = true }
    if (snapshot[16 + i] !== projection[i]) { snapshot[16 + i] = projection[i]; moved = true }
  }
  return moved
}

export function AngleDimension({ cid, dim, interaction, planeTransform, freeWedge = false }: {
  cid: string
  dim: { kind: string; p1: [number, number]; p2: [number, number]; p3: [number, number]; p4: [number, number]; value: number; pos?: [number, number]; supplement?: true }
  interaction?: DimInteraction
  planeTransform?: PlaneTransform
  // The placement preview: no row exists yet, so the wedge follows the cursor
  // the way the click will author it, instead of holding an unflagged pair.
  freeWedge?: boolean
}) {
  // Angle dimensions carry an orientation sign (which handedness the value
  // pins). The edit dialog's Flip side button swaps it; the current handedness
  // is read from the rendered line directions, so flipping just negates it.
  const onFlip = useCallback(() => {
    if (!interaction) return
    const current = angleDimensionSign(dim.p1, dim.p2, dim.p3, dim.p4)
    getSketchCallback('onMutation')?.({
      type: 'set_constraint_sign', featureId: interaction.featureId, constraintId: cid, sign: -current,
    })
  }, [interaction, cid, dim.p1, dim.p2, dim.p3, dim.p4])
  const activeDragPos = useActiveLabelDrag(cid)

  // Label offset relative to the arc vertex. While dragging, the vertex is the
  // anchor stored at pointer-down; otherwise it is recomputed below, so convert
  // the live drag world position into a vertex-relative offset lazily.
  const draggedPos: [number, number] | undefined = activeDragPos
    ? [activeDragPos[0], activeDragPos[1]]
    : undefined

  // First pass to obtain the vertex, then convert a live drag position into a
  // vertex-relative offset and recompute. (computeAngleDimension is cheap.)
  const base = computeAngleDimension(dim.p1, dim.p2, dim.p3, dim.p4, dim.pos)
  const effectivePos: [number, number] | undefined = draggedPos
    ? [draggedPos[0] - base.vx, draggedPos[1] - base.vy]
    : dim.pos
  // The row keeps its authored wedge pair, however the lines move and wherever
  // the label is dragged: placement decides which angle this is, a drag only
  // moves the label.
  const {
    vx, vy, arcR, a0deg, a1deg, arcSpan, labelAngleDeg, labelX, labelY, isSupplement,
    isInside, farLeg, drawnA0deg, drawnSpan,
  } = computeAngleDimension(
    dim.p1, dim.p2, dim.p3, dim.p4, effectivePos,
    freeWedge ? undefined : dim.supplement === true,
  )

  // The render value is theta, the angle the lines pin. A label in a
  // supplement wedge shows 180 - theta, which is the number the row stores.
  const displayedValue = isSupplement ? 180 - dim.value : dim.value
  const valueText = `${displayedValue % 1 === 0 ? displayedValue : displayedValue.toFixed(1)}°`

  const { color, driven, hovered, title, onOver, onOut, onClick, onDoubleClick, resetDragMoved, isDragged } =
    useDimInteraction(cid, displayedValue, interaction, false, onFlip, 'angle', 'angle')
  const label = dimensionLabelText(interaction?.name, valueText, driven)
  const labelTitle = interaction?.name?.trim() && !interaction?.atExtreme ? label : title

  // Arc endpoint ray directions (radians) for arrowhead tangents.
  const angle1 = a0deg * DEG
  const angle2 = a1deg * DEG

  // The label is a screen-space overlay, so "which part of the arc is under the
  // text" is a camera question, answered every frame. The sketch plane's matrix
  // puts the arc and label in the same world frame the scene group uses.
  const camera = useThree(s => s.camera)
  const size = useThree(s => s.size)
  const invalidate = useThree(s => s.invalidate)
  const viewportWidth = size?.width ?? 0
  const viewportHeight = size?.height ?? 0
  const planeMatrix = useMemo(() => buildPlaneMatrix(planeTransform), [planeTransform])

  // A collapsed wedge (parallel measured lines) has no arc: the arrows still
  // mark the angle, but sampleArc would read a zero span as a full circle.
  const hasArc = arcSpan !== 0
  const arcPts = useMemo(
    () => sampleArc(vx, vy, arcR, drawnA0deg, drawnA0deg + drawnSpan),
    [vx, vy, arcR, drawnA0deg, drawnSpan],
  )
  const arcFlat = useMemo(() => arcPts.flat(), [arcPts])

  const arcARef = useRef<Line2>(null)
  const arcBRef = useRef<Line2>(null)
  const { onTextElement, measure } = useMeasuredLabelText(label, invalidate)

  // Per-frame writes are skipped while their inputs are unchanged. The geometry
  // memo above is what makes that safe: drei rebuilds a Line's geometry only
  // when `points` changes identity, so a selection or hover re-render does not
  // reset the halves to the initial full arc under this cache. That identity is
  // a cache input too, as is the sketch plane: a rebuilt geometry comes back as
  // the whole arc and must be cut again even when the numbers look unchanged.
  const written = useRef({
    width: -1, height: -1, vx: NaN, vy: NaN, arcR: NaN,
    drawnA0deg: NaN, drawnSpan: NaN, labelAngleDeg: NaN,
    planeMatrix: null as Matrix4 | null,
    arcPts: null as [number, number, number][] | null,
  })
  const cameraSnapshot = useRef<number[]>(new Array(32).fill(NaN))

  useFrame(() => {
    if (!hasArc) return
    const box = measure()
    if (!box) return
    const moved = cameraMoved(camera, cameraSnapshot.current)
    const w = written.current
    if (
      !moved && box.width === w.width && box.height === w.height
      && vx === w.vx && vy === w.vy && arcR === w.arcR
      && drawnA0deg === w.drawnA0deg && drawnSpan === w.drawnSpan && labelAngleDeg === w.labelAngleDeg
      && planeMatrix === w.planeMatrix && arcPts === w.arcPts
    ) return
    written.current = {
      width: box.width, height: box.height, vx, vy, arcR, drawnA0deg, drawnSpan, labelAngleDeg,
      planeMatrix, arcPts,
    }

    if (!projectToScreenPx(camera, viewportWidth, viewportHeight, planeMatrix, labelX, labelY, labelScreen)) {
      // No screen position for the box: keep the arc whole rather than guess.
      showLinePoints(arcARef.current, arcFlat)
      showLinePoints(arcBRef.current, arcFlat)
      return
    }
    // The label is level, so its footprint is an axis-aligned screen rectangle:
    // exactly the box the browser laid out, plus the same breathing room the
    // linear line keeps off the glyphs.
    const halfWidth = box.width / 2 + LABEL_GAP_PADDING_PX
    const halfHeight = box.height / 2 + LABEL_GAP_PADDING_PX
    const insideLabel = (angleDeg: number): boolean => {
      const rad = angleDeg * DEG
      const onArc = projectToScreenPx(
        camera, viewportWidth, viewportHeight, planeMatrix,
        vx + arcR * Math.cos(rad), vy + arcR * Math.sin(rad), arcScreen,
      )
      // A point that cannot be projected cannot be under the text.
      if (!onArc) return false
      return Math.abs(arcScreen.x - labelScreen.x) <= halfWidth
        && Math.abs(arcScreen.y - labelScreen.y) <= halfHeight
    }

    const ranges = arcLabelGap(drawnA0deg, drawnSpan, labelAngleDeg, insideLabel)
    const writeRange = (line: Line2 | null, range: ArcRange | undefined) => {
      if (!range) {
        hideLine(line)
        return
      }
      // Every range span is within (-180, 180], so sampleArc takes the short
      // way round it.
      showLinePoints(line, sampleArc(vx, vy, arcR, range.a0, range.a0 + range.span).flat())
    }
    writeRange(arcARef.current, ranges[0])
    writeRange(arcBRef.current, ranges[1])
  })

  // The arrow tips: the arc's crossing with each leg, at arcR.
  const arcStartPt: [number, number, number] = [vx + arcR * Math.cos(angle1), vy + arcR * Math.sin(angle1), 0]
  const arcEndPt: [number, number, number] = [vx + arcR * Math.cos(angle2), vy + arcR * Math.sin(angle2), 0]

  // Radial witness lines. A measured segment lies along its ray at signed radii
  // [sMin, sMax] from the vertex. When the arc radius falls outside that range
  // the arc no longer touches the segment, so extend the segment along the ray
  // out to the arc endpoint (gap at the geometry, overshoot past the arrow tip).
  // Null (no witness needed) when the arc sits on the segment.
  const witnessAStart = computeRadialWitnessStart(vx, vy, arcR, dim.p1[0], dim.p1[1], dim.p2[0], dim.p2[1], angle1)
  const witnessBStart = computeRadialWitnessStart(vx, vy, arcR, dim.p3[0], dim.p3[1], dim.p4[0], dim.p4[1], angle2)

  // Arc tangent directions at each endpoint (unit tangent in arc travel direction).
  // Forward tangent at angle th: (-sin(th), cos(th)) * sign where sign = +1 CCW, -1 CW.
  const arcSign = arcSpan >= 0 ? 1 : -1
  const a0r = angle1, a1r = angle2
  // Tangent pointing INTO the arc span at each endpoint:
  //   arcStart: forward arc direction (into span)
  //   arcEnd:   backward arc direction (into span from the end)
  const tanStartInX = -Math.sin(a0r) * arcSign, tanStartInY = Math.cos(a0r) * arcSign
  const tanEndInX   =  Math.sin(a1r) * arcSign, tanEndInY   = -Math.cos(a1r) * arcSign
  // Which side of its leg each arrow comes from: the wedge for a label inside,
  // beyond the leg for one outside.
  const fromSide = isInside ? 1 : -1

  const onPointerDown = useDimLabelPointerDown(cid, interaction, resetDragMoved, vx, vy, labelX, labelY)
  useDimLabelRegistration({ cid, interaction, isDragged, labelX, labelY, planeTransform, onClick, onOver, onOut, onDoubleClick, onPointerDown })

  return (
    <group key={cid}>
      {/* Radial witness lines connecting the measured segments to the arc */}
      {witnessAStart && <ExtensionLine start={witnessAStart} end={[arcStartPt[0], arcStartPt[1]]} color={color} />}
      {witnessBStart && <ExtensionLine start={witnessBStart} end={[arcEndPt[0], arcEndPt[1]]} color={color} />}

      {/* Two halves, cut around the value each frame. Until that frame both
          carry the whole arc, so nothing is ever a zero-length segment. */}
      {hasArc && (
        <>
          <Line ref={arcARef} points={arcPts} color={color} lineWidth={1} {...dimensionRenderLayer()} />
          <Line ref={arcBRef} points={arcPts} color={color} lineWidth={1} {...dimensionRenderLayer()} />
        </>
      )}

      {/* Arrows tangent to the arc, tips on the legs. Label inside the wedge:
          they point outward. |<---arc-X-arc--->|
          Label outside: they point inward, and the arc's own extension to the
          label is the near one's tail. ->|----arc----|<---X */}
      <Arrowhead tip={[arcStartPt[0], arcStartPt[1]]} from={[arcStartPt[0] + fromSide * tanStartInX, arcStartPt[1] + fromSide * tanStartInY]} color={color} />
      <Arrowhead tip={[arcEndPt[0],   arcEndPt[1]  ]} from={[arcEndPt[0]   + fromSide * tanEndInX,   arcEndPt[1]   + fromSide * tanEndInY  ]} color={color} />
      {farLeg === 'a' && <ArrowTail origin={[arcStartPt[0], arcStartPt[1]]} dir={[-tanStartInX, -tanStartInY]} color={color} />}
      {farLeg === 'b' && <ArrowTail origin={[arcEndPt[0], arcEndPt[1]]} dir={[-tanEndInX, -tanEndInY]} color={color} />}

      {/* Interaction hit area and label text */}
      <DimensionLabel
        cid={cid} enabled={!!interaction}
        x={labelX} y={labelY} label={label} color={color}
        title={labelTitle}
        hovered={hovered}
        isDragged={isDragged}
        onTextElement={onTextElement}
      />
    </group>
  )
}
