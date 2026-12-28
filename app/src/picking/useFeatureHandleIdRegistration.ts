import { useEffect, useMemo } from 'react'
import { useIdPipeline } from './IdPipelineContext'
import { useRegisteredPart } from './idRegistrationUtils'
import { FEATURE_HANDLE_LAYER_NAME } from './layerNames'
import { polylinePickable } from './probeMarks'
import { clearProbeSource, probeSourceKeys, replaceProbeSource } from './sceneProbeStore'
import { isDevBuild } from '@/kernel/isDevBuild'
import type { Vec3 } from '@/utils/vec3'

/** Selection-id key for a feature editing handle. */
export function featureHandleKey(featureId: string, field: string): string {
  return `fhandle:${featureId}:${field}`
}

type FeatureHandleIdentity =
  | { featureId: string; field: string; key?: undefined }
  // A handle whose key is already canonical in its own module (the section's
  // rings use `section:ring:<angle>`), rather than feature/field shaped.
  | { key: string; featureId?: undefined; field?: undefined }

interface FeatureHandleGeometry {
  // Where the handle sits in the world.
  anchor: Vec3
  /**
   * The handle's shape: a chain in CSS pixels around the anchor, along the world
   * axes. The ID layer scales it with the camera it renders, so a zoom needs no
   * new registration. All consecutive segments answer under ONE key: a ring is
   * one grab target, not one per sampled segment. Pass a memoized array, a fresh
   * one registers again.
   */
  points: ReadonlyArray<Vec3> | undefined
  // Where an arrow's tail starts, in world space. It runs to the anchor and is
  // as long as the model says, so it cannot be part of the pixel chain.
  tailStart?: Vec3
  enabled?: boolean
}

function chainSegments(chain: ReadonlyArray<Vec3>): Float32Array {
  const positions = new Float32Array((chain.length - 1) * 6)
  for (let i = 0; i < chain.length - 1; i++) {
    positions.set(chain[i], i * 6)
    positions.set(chain[i + 1], i * 6 + 3)
  }
  return positions
}

/**
 * Register a feature editing handle into the featureHandle ID layer.
 *
 * The layer is priority=80 / no-depth, so the handle's pixels win over every
 * other layer, matching the always-on-top drawing. The handle is one or more
 * line segments: an arrow registers its shaft up to the tip, a ring its closed
 * chain. The resolver's snap window then gives the whole handle the same grab
 * slop a vertex point gets, instead of only one point on a much longer visual.
 */
export function useFeatureHandleIdRegistration(
  params: FeatureHandleIdentity & FeatureHandleGeometry,
): void {
  const pipeline = useIdPipeline()
  const { enabled = true, points } = params
  const entityKey = params.key !== undefined
    ? params.key
    : featureHandleKey(params.featureId, params.field)
  // A second part of the same handle: it shares the key, hence the id.
  const tailPartKey = `${entityKey}#tail`

  // Scalars keep the effects stable across renders that hand in fresh arrays.
  const [ax, ay, az] = params.anchor
  const hasTail = params.tailStart !== undefined
  const [tx, ty, tz] = params.tailStart ?? params.anchor

  const geometry = useMemo(() => {
    if (!points || points.length < 2) return null
    const anchor: Vec3 = [ax, ay, az]
    const tailStart: Vec3 | null = hasTail ? [tx, ty, tz] : null
    return {
      anchor,
      points,
      tailStart,
      head: chainSegments(points),
      tail: tailStart && chainSegments([tailStart, anchor]),
    }
  }, [points, ax, ay, az, hasTail, tx, ty, tz])

  const registered = enabled && geometry !== null

  // The probe publishes the same shape the layer registers, tail and head as
  // one mark, so a handle keeps one name and one aim point.
  useEffect(() => {
    if (!registered || !geometry) return
    const probeKey = probeSourceKeys.featureHandle(entityKey)
    replaceProbeSource(probeKey, [
      polylinePickable(
        FEATURE_HANDLE_LAYER_NAME, entityKey,
        geometry.tailStart ? [geometry.tailStart] : [],
        { anchor: geometry.anchor, offsets: geometry.points },
      ),
    ])
    return () => clearProbeSource(probeKey)
  }, [registered, entityKey, geometry])

  useRegisteredPart(
    pipeline,
    registered,
    entityKey,
    (p) => {
      if (!geometry) return false
      const layer = p.featureHandleLayer
      try {
        layer.registerPart({
          partKey: entityKey,
          segmentPositions: geometry.head,
          segmentToEdge: new Array(geometry.head.length / 6).fill(0),
          edgeQueries: [entityKey],
          anchor: geometry.anchor,
        })
        if (geometry.tail) {
          layer.registerPart({
            partKey: tailPartKey,
            segmentPositions: geometry.tail,
            segmentToEdge: [0],
            edgeQueries: [entityKey],
          })
        }
        return true
      } catch (err) {
        // No error boundary above a passive effect throw here: a registerBody
        // failure would unmount the viewport root. Warn and return false, as
        // the body hooks do; useRegisteredBody skips markDirty on false. It
        // skips the cleanup too, so a head whose tail failed is taken back here.
        layer.unregisterPart(entityKey)
        if (isDevBuild()) console.warn('Feature handle ID registration failed; continuing without it', { entityKey, err })
        return false
      }
    },
    (p) => {
      p.featureHandleLayer.unregisterPart(entityKey)
      p.featureHandleLayer.unregisterPart(tailPartKey)
    },
    [geometry],
  )
}
