// The React seam over the reveal clock: it owns the one timeout for the next
// deadline and turns the canvas hover into per-joint enters and leaves. A joint
// sees one enter when its first source is live and one leave when the last one
// lets go, so two tiles sharing a source cannot cancel each other.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import {
  canvasHoverSources,
  createTileReveal,
  jointHasSource,
  nextTileDeadline,
  tileRevealStep,
  visibleTileJoints,
  type TileRevealJoint,
  type TileRevealState,
} from '@/components/Geometry3D/tileReveal'

export interface TileRevealControl {
  /** The joints whose grid is mounted: held by a live source, by a selection,
   *  or still inside their hide window. */
  visible: ReadonlySet<string>
  tileEnter: (joint: string) => void
  tileLeave: (joint: string) => void
}

/**
 * `keptJoints` are the joints a selection holds (a selected constraint, an
 * open context menu's tile, a selected sketch entity). They bypass the show
 * delay and follow the ordinary hide clock once released. `active` is the
 * stale-geometry gate: false resets every clock to idle, so a drag never leaves
 * a joint pending behind the hidden overlay.
 */
export function useTileReveal(
  featureId: string,
  joints: readonly TileRevealJoint[],
  keptJoints: ReadonlySet<string>,
  active: boolean,
): TileRevealControl {
  const [reveal, setReveal] = useState<TileRevealState>(createTileReveal)
  const hoveredSelectionId = useSketchEditorStore(s => s.hoveredSelectionId)
  const hoveredVertexId = useSketchEditorStore(s => s.hoveredVertexId)
  const hoveredVertexPosition = useSketchEditorStore(s => s.hoveredVertexPosition)

  const sources = useMemo(
    () => canvasHoverSources(featureId, hoveredSelectionId, hoveredVertexId, hoveredVertexPosition),
    [featureId, hoveredSelectionId, hoveredVertexId, hoveredVertexPosition],
  )
  // The live set is hover plus selection: either one holds the joint, and only
  // the last of them to let go starts a hide. Which reason a joint entered by
  // decides its first event, so a tap (selection) shows at once while a hover
  // waits the 500 ms.
  const liveJoints = useMemo(() => {
    const keys = new Set<string>(keptJoints)
    for (const joint of joints) if (jointHasSource(joint, sources)) keys.add(joint.key)
    return keys
  }, [joints, keptJoints, sources])
  // The set's content is the invalidation key: the joints array is rebuilt on
  // every render, but a hover that did not change the live joints must not
  // restart a clock.
  const liveSignature = [...liveJoints].sort().join('\n')
  const liveJointsRef = useRef<ReadonlySet<string>>(new Set())
  // A joint whose tile the pointer rests on is held even when the canvas hover
  // has already let go: moving from the line onto the grid clears the hover
  // first, and that source leave must not start a countdown under the pointer.
  const tileHeldRef = useRef<ReadonlySet<string>>(new Set())

  useEffect(() => {
    const now = Date.now()
    const previous = liveJointsRef.current
    const entered = [...liveJoints].filter(key => !previous.has(key))
    const left = [...previous].filter(key => !liveJoints.has(key) && !tileHeldRef.current.has(key))
    liveJointsRef.current = liveJoints
    if (entered.length === 0 && left.length === 0) return
    setReveal(prev => {
      let next = prev
      for (const key of left) next = tileRevealStep(next, { type: 'sourceLeave', joint: key, now })
      for (const key of entered) {
        next = tileRevealStep(next, keptJoints.has(key)
          ? { type: 'hold', joint: key, now }
          : { type: 'sourceEnter', joint: key, now })
      }
      return next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- liveSignature is the content identity of liveJoints
  }, [liveSignature])

  useEffect(() => {
    if (active) return
    liveJointsRef.current = new Set()
    tileHeldRef.current = new Set()
    setReveal(createTileReveal())
  }, [active])

  useEffect(() => {
    const deadline = nextTileDeadline(reveal)
    if (deadline === null) return
    const id = setTimeout(() => {
      setReveal(prev => tileRevealStep(prev, { type: 'tick', now: Date.now() }))
    }, Math.max(0, deadline - Date.now()))
    return () => clearTimeout(id)
  }, [reveal])

  return {
    visible: visibleTileJoints(reveal),
    tileEnter: joint => {
      const held = new Set(tileHeldRef.current)
      held.add(joint)
      tileHeldRef.current = held
      setReveal(prev => tileRevealStep(prev, { type: 'tileEnter', joint, now: Date.now() }))
    },
    tileLeave: joint => {
      if (tileHeldRef.current.has(joint)) {
        const held = new Set(tileHeldRef.current)
        held.delete(joint)
        tileHeldRef.current = held
      }
      setReveal(prev => tileRevealStep(prev, { type: 'tileLeave', joint, now: Date.now() }))
    },
  }
}
