// Registers the triad gizmo's grab regions into the gizmoHandle ID layer.
// Renders nothing: TriadGizmo owns the visuals, this owns what a pointer can
// hit. Splitting them is the point -- the gizmo draws with depthTest off, and
// only the ID buffer's layer priority reproduces that rule for picking.
//
// The gizmo keeps one size on screen, so its regions are registered in pixels
// around the part's anchor and the ID layer scales them with the camera it
// renders. A zoom rebuilds nothing here.

import { useId, useMemo } from 'react'
import { useIdPipeline } from '@/picking'
import { useRegisteredPart } from '@/picking/idRegistrationUtils'
import { buildGizmoPickGeometry, GIZMO_PIXELS } from '@/utils/gizmoPickGeometry'
import type { Quat, Vec3 } from '@/utils/transform3d'

interface GizmoPickLayerProps {
  origin: Vec3
  orientation: Quat
  /**
   * False while a gesture is running: the gizmo then tracks the pointer every
   * frame, and re-registering that fast would thrash the ID buffer to answer a
   * question nobody is asking mid-drag.
   */
  enabled: boolean
}

export default function GizmoPickLayer({ origin, orientation, enabled }: GizmoPickLayerProps) {
  const pipeline = useIdPipeline()
  // Per-instance, not a module constant: a second mount (a split view, or a
  // StrictMode remount whose cleanup races the new register) must not overwrite
  // the first's registration, and one instance's unregister must not remove the
  // other's. The single-viewport-only invariant is broader than this layer.
  const partKey = `assembly-triad-gizmo:${useId()}`

  const [ox, oy, oz] = origin
  const [qx, qy, qz, qw] = orientation

  // Disabled means the layer answers no picks, and useRegisteredBody returns
  // before registering anyway. Building the 1158-triangle soup here would only
  // throw it away the same frame, so the ternary skips the build entirely; the
  // memo factory still runs per move while disabled, but it is now a null return.
  const geometry = useMemo(
    () => (enabled ? buildGizmoPickGeometry([qx, qy, qz, qw], GIZMO_PIXELS) : null),
    [enabled, qx, qy, qz, qw],
  )

  useRegisteredPart(
    pipeline,
    enabled,
    partKey,
    (p) => {
      if (!geometry) return false
      p.gizmoHandleLayer.registerPart({ partKey, ...geometry, anchor: [ox, oy, oz] })
      return true
    },
    (p) => p.gizmoHandleLayer.unregisterPart(partKey),
    [geometry, ox, oy, oz],
  )

  return null
}
