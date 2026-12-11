// The protractor the triad grows while a rotation ring is being dragged: ticks
// every snap step, a datum line where the drag started, a live line where it is
// now, the wedge between them and a numeric readout.
//
// A thin renderer. Every position, the dial's own counter-rotation, the wrapping
// decision for sweeps past a full turn and the readout's wording live in
// utils/angleDialGeometry.ts, so the dial stays testable without a viewport.
//
// Drawn with `depthTest: false` and a renderOrder above the triad's, matching
// the gizmo it annotates: the dial sits at the part's origin, usually inside the
// solid, and would otherwise be swallowed by the body it is measuring.

import { Suspense, useMemo } from 'react'
import { Billboard, Line, Text } from '@react-three/drei'
import * as THREE from 'three'
import { LABEL_CHARACTERS, LABEL_FONT } from '@/components/Viewport/labelFont'
import {
  DIAL_READOUT_RADIUS, dialCounterRotation, dialReadoutPosition, dialSpoke, dialSweepVertices,
  dialTicks, formatSwingDegrees, nearestTickIndex,
} from '@/utils/angleDialGeometry'
import {
  DIAL_SWEEP_OPACITY, DIAL_TICK_OPACITY, DIAL_TICK_OPACITY_DISARMED,
  TRIAD_COLOR, TRIAD_COLOR_DIM, TRIAD_COLOR_HOVER,
} from '@/utils/core/gizmoColors'
import { RENDER_ORDER_GIZMO, RENDER_ORDER_GIZMO_EMPHASIS } from '@/utils/core/partColors'
import type { GizmoRingAxis } from '@/utils/gizmoPickGeometry'

// The dial is part of the triad, so it stays in the triad's one hue and says
// everything through brightness instead: dim for the reference marks the drag
// is measured against, base for the live reading, the emphasis shade once a
// snap actually engages. See utils/core/gizmoColors.
const DATUM_COLOR = TRIAD_COLOR_DIM
const TICK_COLOR = TRIAD_COLOR_DIM
const LIVE_COLOR = TRIAD_COLOR
const SNAP_COLOR = TRIAD_COLOR_HOVER

// The dial's line art is the triad's emphasis band, one above the triad itself;
// its readout sits at the triad's own band, because a Billboard is a group and
// the text used to inherit the dial group's order. Both come from the table in
// utils/core/partColors, never from a literal here.
const RENDER_ORDER = RENDER_ORDER_GIZMO_EMPHASIS
const READOUT_RENDER_ORDER = RENDER_ORDER_GIZMO

const READOUT_SIZE = DIAL_READOUT_RADIUS * 0.2

interface AngleDialProps {
  def: GizmoRingAxis
  // Bearing the sweep is read from, a quarter turn, measured from `def.u`.
  datum: number
  // The snapped swing the part is receiving, unwrapped and unbounded.
  swing: number
  snapped: boolean
  /**
   * Whether snapping is in play at all: false once the cursor is pulled outside
   * the ring. Distinct from `snapped`, which is only this frame's outcome.
   */
  snapArmed: boolean
  /**
   * Undo the swing the dial's own group carries. The assembly triad poses its
   * whole gizmo with the part's LIVE orientation, drag included, so the dial
   * must turn back into the pointer-down frame. A caller that draws the dial in
   * a fixed ring frame (the section plane) leaves this off.
   */
  counterRotate?: boolean
}

export default function AngleDial({
  def, datum, swing, snapped, snapArmed, counterRotate = true,
}: AngleDialProps) {
  const ticks = useMemo(() => dialTicks(def), [def])
  const sweep = useMemo(() => dialSweepVertices(def, datum, swing), [def, datum, swing])
  const datumLine = useMemo(() => dialSpoke(def, datum), [def, datum])
  const liveLine = useMemo(() => dialSpoke(def, datum + swing), [def, datum, swing])
  const readoutAt = dialReadoutPosition(def, datum, swing)
  // The group TriadGizmo nests this in carries the live drag, so without taking
  // that swing back out the dial would ride round with the part it is measuring:
  // see dialCounterRotation. This is what makes the dial a protractor.
  const counterRotation = useMemo(
    () => (counterRotate ? dialCounterRotation(def, swing) : null),
    [def, swing, counterRotate],
  )

  // While snapped the live line lands exactly on a tick, so lighting that tick
  // up as well makes the click visible even when the line covers it.
  const litTick = snapped ? nearestTickIndex(datum + swing) : -1

  return (
    // Deliberately no renderOrder on this group. three.js turns a Group's
    // renderOrder into the groupOrder of its subtree and the render-list sort
    // compares groupOrder before renderOrder, so one here outranks the
    // collision/ID debug pass (IdDebugOverlay, renderOrder 9999 at groupOrder 0)
    // and paints the dial over it. Each drawn child names RENDER_ORDER itself,
    // which is what actually lifts the dial above the triad and the body.
    <group quaternion={counterRotation ?? undefined}>
      <mesh renderOrder={RENDER_ORDER}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[sweep, 3]} />
        </bufferGeometry>
        <meshBasicMaterial
          color={snapped ? SNAP_COLOR : LIVE_COLOR}
          transparent
          opacity={DIAL_SWEEP_OPACITY}
          side={THREE.DoubleSide}
          depthTest={false}
          depthWrite={false}
        />
      </mesh>

      {ticks.map((tick, i) => (
        <Line
          key={tick.angle}
          points={[tick.start, tick.end]}
          color={i === litTick ? SNAP_COLOR : TICK_COLOR}
          lineWidth={tick.major ? 2 : 1}
          depthTest={false}
          transparent
          opacity={snapArmed ? DIAL_TICK_OPACITY : DIAL_TICK_OPACITY_DISARMED}
          renderOrder={RENDER_ORDER}
        />
      ))}

      <Line
        points={datumLine}
        color={DATUM_COLOR}
        lineWidth={1.5}
        dashed
        dashSize={0.05}
        gapSize={0.04}
        depthTest={false}
        transparent
        renderOrder={RENDER_ORDER}
      />
      <Line
        points={liveLine}
        color={snapped ? SNAP_COLOR : LIVE_COLOR}
        lineWidth={snapped ? 3 : 2}
        depthTest={false}
        transparent
        renderOrder={RENDER_ORDER}
      />

      {/* Billboarded because the dial lies in the ring's plane, which the user
          is often looking at edge-on; the readout has to stay legible there. */}
      <Billboard position={readoutAt}>
        {/* The readout suspends on its font, and R3F gives the whole Canvas a
            single Suspense boundary, so without a local one a cold font would
            blank the entire viewport in the middle of a rotation drag. The
            font args must be the shared ones: they are the suspend key drei
            looks the warm-up up under, and a mismatch here puts this <Text>
            back on a cold entry. See labelFont.ts. */}
        <Suspense fallback={null}>
          <Text
            font={LABEL_FONT}
            characters={LABEL_CHARACTERS}
            fontSize={READOUT_SIZE}
            anchorX="center"
            anchorY="middle"
            renderOrder={READOUT_RENDER_ORDER}
          >
            {formatSwingDegrees(swing)}
            <meshBasicMaterial
              color={snapped ? SNAP_COLOR : LIVE_COLOR}
              depthTest={false}
              transparent
              toneMapped={false}
            />
          </Text>
        </Suspense>
      </Billboard>
    </group>
  )
}
