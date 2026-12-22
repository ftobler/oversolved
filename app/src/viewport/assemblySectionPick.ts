// The assembly's half of the section pick: one ID-buffer hit to a plane source.
import type { AnchorPose } from '@/kernel/partBundle'
import { FACE_LAYER_NAME, PLANE_LAYER_NAME } from '@/picking/layerNames'
import type { MateRef } from '@/types/cad'
import { assemblyBuiltinEntityKey, type EntityMateRefs } from '@/utils/anchorCandidates'
import { ASSEMBLY_FRONT_ID, ASSEMBLY_RIGHT_ID, ASSEMBLY_TOP_ID } from '@/utils/assemblyBuiltins'
import type { BuiltinSectionPlaneId, SectionPlaneSource } from '@/viewport/sectionTypes'

const ASSEMBLY_BUILTIN_PLANES: Readonly<Record<string, BuiltinSectionPlaneId>> = {
  [assemblyBuiltinEntityKey(ASSEMBLY_FRONT_ID)]: 'front',
  [assemblyBuiltinEntityKey(ASSEMBLY_TOP_ID)]: 'top',
  [assemblyBuiltinEntityKey(ASSEMBLY_RIGHT_ID)]: 'right',
}

/**
 * The assembly's source for one ID-buffer hit, or null when the hit names no
 * plane. A face counts only through its own planar anchor, so a curved face, an
 * edge and a vertex are all refused by the same rule.
 */
export function assemblySectionSource(
  hit: { layer: string; entityKey: string },
  entityMateRefs: Readonly<EntityMateRefs>,
  anchorOf: (ref: MateRef) => Pick<AnchorPose, 'kind'> | undefined,
): SectionPlaneSource | null {
  if (hit.layer === PLANE_LAYER_NAME) {
    const builtin = ASSEMBLY_BUILTIN_PLANES[hit.entityKey]
    return builtin ? { kind: 'builtin', id: builtin } : null
  }
  if (hit.layer !== FACE_LAYER_NAME) return null
  // A face's list leads with its own surface anchor; anything after it belongs
  // to a neighbour and must not stand in for a curved face.
  const own = entityMateRefs[hit.entityKey]?.[0]
  return own && anchorOf(own)?.kind === 'plane' ? { kind: 'mate_ref', ref: own } : null
}
