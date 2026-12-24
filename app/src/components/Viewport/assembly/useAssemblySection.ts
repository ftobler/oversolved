// The assembly viewport's side of the section view: the frame its cut stands on,
// the press that grabs the arrow or a tilt ring, and the click that names the
// section plane while the card's chip is armed. The gizmo itself is the shared
// SectionPlaneHandle; the part editor's dispatcher does this job over there.
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { getFeatureHandleCallbacks } from '@/components/Viewport/idDispatch/featureHandleCallbacks'
import { useToastSafe } from '@/contexts/ToastContext'
import { useAssemblyStore } from '@/stores/assemblyStore'
import { SECTION_FACE_NOT_FLAT_REASON, sectionControlsShown, useSectionStore } from '@/stores/sectionStore'
import type { MateRef } from '@/types/cad'
import { lookupAnchor, type AnchorDescriptorTable, type AnchorTable } from '@/utils/anchorGizmos'
import { decideAssemblyHit, type AssemblyHit } from '@/utils/assemblyHitDecision'
import type { AssemblyPartGroup } from '@/utils/assemblyRender'
import { entityKeysForRef } from '@/utils/mateHighlight'
import { assemblySectionBounds } from '@/viewport/assemblySectionBounds'
import { assemblySectionSource } from '@/viewport/assemblySectionPick'
import type { PointerClaims } from '@/viewport/pointerClaim'
import type { SectionPlaneSource } from '@/viewport/sectionTypes'
import { useAssemblySectionFrame } from '@/viewport/useAssemblySectionFrame'
import { useSectionPipelineEffects } from '@/viewport/useSection'

/** The plane one hit would give the section, or null when a pick refuses it.
 *  Hover and click both ask this, so nothing lights that a click would refuse. */
export function sectionSourceForHit(hit: AssemblyHit): SectionPlaneSource | null {
  const { entityMateRefs, localAnchors, anchorDescriptors } = useAssemblyStore.getState()
  // The local table is enough here: a pose changes where a face is, never
  // whether it is flat.
  const anchorOf = (ref: MateRef) => lookupAnchor(localAnchors, ref, anchorDescriptors)
  return assemblySectionSource(hit, entityMateRefs, anchorOf)
}

export interface AssemblySectionArgs {
  anchors: Readonly<AnchorTable>
  descriptors: Readonly<AnchorDescriptorTable> | undefined
  groups: ReadonlyArray<AssemblyPartGroup>
  pointerClaims: PointerClaims
  clearHover: () => void
}

export function useAssemblySection({
  anchors, descriptors, groups, pointerClaims, clearHover,
}: AssemblySectionArgs) {
  const controlsShown = useSectionStore(sectionControlsShown)
  const picking = useSectionStore(s => s.picking)
  const plane = useSectionStore(s => s.plane)
  const entityMateRefs = useAssemblyStore(s => s.entityMateRefs)
  const reject = useToastSafe().reject

  const frame = useAssemblySectionFrame(anchors, descriptors)
  // The pick buffer and the hover follow the cut, as in the part editor.
  useSectionPipelineEffects(frame, clearHover)

  // Arming narrows what hover may resolve, and the highlight standing from the
  // wider set would only correct itself on the next move.
  const wasPicking = useRef(picking)
  useEffect(() => {
    if (wasPicking.current === picking) return
    wasPicking.current = picking
    clearHover()
  }, [picking, clearHover])

  const modelBounds = useMemo(() => (controlsShown ? assemblySectionBounds(groups) : null), [controlsShown, groups])

  // The picked face stays lit while the chip is armed, as a held pick does in
  // the part editor.
  const heldKeys = useMemo(
    () => entityKeysForRef(picking && plane.kind === 'mate_ref' ? plane.ref : undefined, entityMateRefs),
    [picking, plane, entityMateRefs],
  )

  // The press the section took. It outlives the release, because the click that
  // follows (and a touch hold's menu) still belongs to it; the next press
  // clears it.
  const takenRef = useRef(false)
  const heldPointerRef = useRef<number | null>(null)

  const setHeld = useCallback((pointerId: number | null) => {
    heldPointerRef.current = pointerId
    useSectionStore.getState().setHandleHeld(pointerId !== null)
  }, [])

  // A new press: forget the last one. False while a handle is held, when the
  // press is a second finger that must open nothing.
  const beginPress = useCallback((): boolean => {
    if (heldPointerRef.current !== null) return false
    takenRef.current = false
    return true
  }, [])

  // Grab the section handle on top of `hits`, if there is one.
  const grab = useCallback((
    hits: readonly AssemblyHit[],
    e: { pointerId: number; clientX: number; clientY: number },
  ): boolean => {
    const key = decideAssemblyHit(hits).sectionHandle
    const callbacks = key === null ? undefined : getFeatureHandleCallbacks(key)
    if (!callbacks) return false
    takenRef.current = true
    setHeld(e.pointerId)
    pointerClaims.claim(e.pointerId)
    callbacks.onPointerDown(e.clientX, e.clientY)
    return true
  }, [pointerClaims, setHeld])

  const isHeld = useCallback(() => heldPointerRef.current !== null, [])
  const tookPress = useCallback(() => takenRef.current, [])

  // The held pointer came up or was torn away.
  const release = useCallback((pointerId: number): boolean => {
    if (heldPointerRef.current !== pointerId) return false
    setHeld(null)
    pointerClaims.release(pointerId)
    return true
  }, [pointerClaims, setHeld])

  // One stationary click while the chip is armed, resolved over the face and
  // plane layers. A miss disarms; a face that is not flat says so and stays
  // armed. The click is spent either way, so the selection is left alone.
  const pickClick = useCallback((hits: readonly AssemblyHit[]) => {
    takenRef.current = true
    const section = useSectionStore.getState()
    if (hits.length === 0) {
      section.cancelPicking()
      return
    }
    const source = sectionSourceForHit(hits[0])
    if (source === null) {
      reject(`Pick refused: ${SECTION_FACE_NOT_FLAT_REASON}`)
      return
    }
    // Clicking the face the section already stands on removes it, the toggle
    // every pick chip has, and leaves the chip armed.
    if (source.kind === 'mate_ref' && heldKeys.has(hits[0].entityKey)) {
      section.clearPicked()
      return
    }
    section.setPlane(source)
    section.cancelPicking()
  }, [heldKeys, reject])

  // The held flag is module-level, so it must not survive the viewport.
  useEffect(() => () => { setHeld(null) }, [setHeld])

  return {
    controlsShown, picking, frame, modelBounds, heldKeys,
    beginPress, grab, isHeld, tookPress, release, pickClick,
  }
}
