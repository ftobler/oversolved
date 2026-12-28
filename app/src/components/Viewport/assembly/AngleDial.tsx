// The protractor the triad grows while a rotation ring is being dragged: ticks
// every snap step, a datum line where the drag started, a live line where it is
// now and the wedge between them. It shows no number (user, 2026-12-22).
//
// A thin renderer. Every position, the dial's own counter-rotation and the
// wrapping decision for sweeps past a full turn live in
// utils/angleDialGeometry.ts, so the dial stays testable without a viewport.
//
// Drawn with `depthTest: false` and a renderOrder above the triad's, matching
// the gizmo it annotates: the dial sits at the part's box centre, inside the
// solid, and would otherwise be swallowed by the body it is measuring. Every
// piece is `transparent` for the same reason as the triad's: a see-through body
// draws after all opaque objects and would veil the dial.

import { useMemo } from 'react'
import { Line } from '@react-three/drei'
import * as THREE from 'three'
import {
  dialCounterRotation, dialSpoke, dialSweepVertices, dialTicks,
} from '@/utils/angleDialGeometry'
import {
  DIAL_SWEEP_OPACITY, TRIAD_COLOR, TRIAD_COLOR_DIM, TRIAD_COLOR_HOVER,
} from '@/utils/core/gizmoColors'
import { RENDER_ORDER_GIZMO_EMPHASIS } from '@/utils/core/partColors'
import type { GizmoRingAxis } from '@/utils/gizmoPickGeometry'

// Every tick shares the held ring's own colour, so the dial reads as one piece
// with the circle it annotates. The datum spoke stays dim as the reference mark
// the swing is measured against; the live line and wedge carry the emphasis
// shade once a snap engages. See utils/core/gizmoColors.
const DATUM_COLOR = TRIAD_COLOR_DIM
const LIVE_COLOR = TRIAD_COLOR
const SNAP_COLOR = TRIAD_COLOR_HOVER

// The triad's emphasis band, one above the triad itself, from the table in
// utils/core/partColors and never from a literal here.
const RENDER_ORDER = RENDER_ORDER_GIZMO_EMPHASIS

interface AngleDialProps {
  def: GizmoRingAxis
  // The colour the ring this dial annotates is drawn in; every tick shares it.
  ringColor: string
  // Bearing the sweep is read from, a quarter turn, measured from `def.u`.
  datum: number
  // The snapped swing the part is receiving, unwrapped and unbounded.
  swing: number
  snapped: boolean
  /**
   * Undo the swing the dial's own group carries. The assembly triad poses its
   * whole gizmo with the part's LIVE orientation, drag included, so the dial
   * must turn back into the pointer-down frame. A caller that draws the dial in
   * a fixed ring frame (the section plane) leaves this off.
   */
  counterRotate?: boolean
}

export default function AngleDial({
  def, ringColor, datum, swing, snapped, counterRotate = true,
}: AngleDialProps) {
  const ticks = useMemo(() => dialTicks(def), [def])
  const sweep = useMemo(() => dialSweepVertices(def, datum, swing), [def, datum, swing])
  const datumLine = useMemo(() => dialSpoke(def, datum), [def, datum])
  const liveLine = useMemo(() => dialSpoke(def, datum + swing), [def, datum, swing])
  // The group TriadGizmo nests this in carries the live drag, so without taking
  // that swing back out the dial would ride round with the part it is measuring:
  // see dialCounterRotation. This is what makes the dial a protractor.
  const counterRotation = useMemo(
    () => (counterRotate ? dialCounterRotation(def, swing) : null),
    [def, swing, counterRotate],
  )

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

      {ticks.map(tick => (
        <Line
          key={tick.angle}
          points={[tick.start, tick.end]}
          color={ringColor}
          lineWidth={tick.major ? 2 : 1}
          depthTest={false}
          transparent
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
    </group>
  )
}
