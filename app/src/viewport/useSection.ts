// The React half of the section view: resolve the source against the live
// solve, keep the shared clipping plane in step, and tell the viewport when to
// repaint and re-render the pick buffer.
//
// The plane itself lives in `viewport/sectionClipping.ts`; everything here is
// wiring so the renderer-free pieces stay testable on their own.
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type * as THREE from 'three'
import type { PartResult, PlaneTransform } from '@/types/cad'
import { getLivePipeline } from '@/picking/IdPipelineContext'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { SECTION_SOURCE_GONE_REASON, sectionControlsShown, useSectionStore } from '@/stores/sectionStore'
import { faceFrameFromSolve } from '@/viewport/faceFrameFromSolve'
import {
  resolveSectionFrame,
  sectionFrameKey,
  sectionPlaneFromFrame,
  type SectionFrame,
  type SectionFrameSources,
  type SectionTilt,
} from '@/viewport/sectionPlane'
import { applySectionClipping, setSectionClipPlane } from '@/viewport/sectionClipping'

type PartSolveResults =
  | Record<string, { plane_transform?: Pick<PlaneTransform, 'rotation' | 'origin'> }>
  | undefined

/** The part editor's lookup: a user plane from the solve, a face from the
 *  bodies. It has no instances, so an assembly reference names nothing here. */
export function partSectionSources(
  solveResults: PartSolveResults,
  parts: Record<string, PartResult> | undefined,
): SectionFrameSources {
  return {
    planeTransform: query => solveResults?.[query]?.plane_transform ?? null,
    faceFrame: (query, pickKey) => {
      const frame = faceFrameFromSolve(parts, query, pickKey)
      return frame ? { normal: frame.normal, point: frame.center } : null
    },
    mateRefFrame: () => null,
  }
}

/** The live part lookup, shared by the section frame and the chip's rule. */
export function usePartSectionSources(): SectionFrameSources {
  const solveResults = usePartEditorStore(s => s.solveResults) as PartSolveResults
  const parts = usePartEditorStore(s => s.parts)
  return useMemo(() => partSectionSources(solveResults, parts), [solveResults, parts])
}

/**
 * The frame the section's source names right now in the part editor, or null
 * when a picked plane or face no longer resolves. Recomputed when the solve
 * result changes, which is what makes a deleted plane turn the section off
 * instead of leaving it clipping against stale geometry. A hidden source body
 * keeps its mesh in the solve, so hiding it no longer switches the section off.
 *
 * Each viewport resolves its own frame once and hands it to everything below:
 * the hooks here read no document store, so the assembly passes its own.
 */
export function usePartSectionFrame(): SectionFrame | null {
  const source = useSectionStore(s => s.plane)
  const sources = usePartSectionSources()
  return useMemo(() => resolveSectionFrame(source, sources), [source, sources])
}

export interface SectionClipState {
  // The section is on and its plane resolves: the clipped materials carry it.
  active: boolean
  frame: SectionFrame | null
  offset: number
  flipped: boolean
  tilt: SectionTilt
}

/**
 * Publish the plane of the viewport's resolved frame to the one shared
 * instance. The layout effect makes the plane current before the frame the
 * store change already requested is drawn.
 */
export function useSectionClip(frame: SectionFrame | null): SectionClipState {
  const enabled = useSectionStore(s => s.enabled)
  const offset = useSectionStore(s => s.offset)
  const flipped = useSectionStore(s => s.flipped)
  const tilt = useSectionStore(s => s.tilt)
  const active = enabled && frame !== null

  useLayoutEffect(() => {
    setSectionClipPlane(active && frame ? sectionPlaneFromFrame(frame, offset, flipped, tilt) : null)
  }, [active, frame, offset, flipped, tilt])

  return { active, frame, offset, flipped, tilt }
}

/**
 * Whether the section is on and its source resolves, as one boolean. Render-path
 * components subscribe to this instead of the resolved frame: the shared plane
 * is mutable, so moving it must not re-render every body. The viewport's section
 * effects publish the derived value.
 */
export function useSectionActive(): boolean {
  return useSectionStore(s => s.enabled && s.resolved)
}

/** Attach the section's clip plane to a material whose identity this component
 *  owns (a memo result). JSX-declared materials carry it as a prop instead. */
export function useSectionOwnedMaterialClipping(
  material: THREE.Material | null | undefined,
  active: boolean,
): void {
  useLayoutEffect(() => {
    applySectionClipping(material, active)
  }, [material, active])
}

/** Switch the ID pipeline's clip + cap machinery on or off. */
export function useSectionPipelineState(active: boolean): void {
  useEffect(() => {
    getLivePipeline()?.setSectionActive(active)
  }, [active])
}

/**
 * The section's debt to the ID buffer, in the same shape as
 * `viewOptionsEffects`: moving, flipping or toggling the section changes the
 * pick image without a camera move, so dirty the buffer and drop the hover that
 * was resolved against the old cut. `clearHover` also invalidates the
 * scheduler's in-flight resolve, so a readback launched a frame earlier cannot
 * resurrect a highlight for a pixel that is now cut away.
 */
export interface SectionChangeTarget {
  markDirty: (reason?: string) => void
  clearHover: () => void
}

export function notifySectionChange(target: SectionChangeTarget): void {
  target.markDirty('section')
  target.clearHover()
}

/**
 * Track every change that moves or toggles the cut, or shows or hides the gizmo
 * drawn over it: the arrow's old pixels would stay clickable, and the hover they
 * lit would stand, until the camera moved. The first render is
 * skipped: mounting does not change the cut, and the registration hooks already
 * dirty the buffer for their own initial state.
 */
export function useSectionPipelineEffects(frame: SectionFrame | null, clearHover: () => void): void {
  const enabled = useSectionStore(s => s.enabled)
  const source = useSectionStore(s => s.plane)
  const offset = useSectionStore(s => s.offset)
  const flipped = useSectionStore(s => s.flipped)
  const tilt = useSectionStore(s => s.tilt)
  const controlsShown = useSectionStore(sectionControlsShown)
  const { active } = useSectionClip(frame)
  const mounted = useRef(false)

  // Publish the derived boolean for the render path, and let a fresh viewport
  // settle it before the first paint that mounts the clipped materials.
  useLayoutEffect(() => {
    useSectionStore.getState().setResolved(active)
  }, [active])

  // A builtin frame never moves, so only a query's frame is worth a dependency.
  // The value key means a solve that produced the same plane does not dirty the
  // buffer for nothing.
  const frameKey = sectionFrameKey(frame)

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true
      return
    }
    notifySectionChange({
      markDirty: reason => getLivePipeline()?.markDirty(reason),
      clearHover,
    })
    // The key is in the deps because a solve can move a picked user plane
    // without any store field changing.
  }, [enabled, controlsShown, source, offset, flipped, tilt, frameKey, clearHover])

  useEffect(() => {
    if (enabled && frame === null) useSectionStore.getState().disable(SECTION_SOURCE_GONE_REASON)
  }, [enabled, frame])

  useSectionPipelineState(active)
}
