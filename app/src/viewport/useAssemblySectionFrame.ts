// The assembly's half of the section frame: a picked face is an anchor in the
// viewport's own drawn table, so the cut follows the part through a drag or a
// settling snap instead of waiting for the next solve.
import { useMemo } from 'react'
import { useSectionStore } from '@/stores/sectionStore'
import {
  lookupAnchor, type AnchorDescriptorTable, type AnchorTable,
} from '@/utils/anchorGizmos'
import { resolveSectionFrame, type SectionFrame } from '@/viewport/sectionPlane'

/** The section's frame at the drawn pose, or null when its face is gone. */
export function useAssemblySectionFrame(
  anchors: Readonly<AnchorTable>,
  descriptors?: Readonly<AnchorDescriptorTable>,
): SectionFrame | null {
  const source = useSectionStore(s => s.plane)
  // Resolved ahead of the memo: the table is rebuilt on every drag tick, but an
  // unmoved part keeps its anchor's identity, so only a real move re-frames.
  const anchor = source.kind === 'mate_ref' ? lookupAnchor(anchors, source.ref, descriptors) : undefined
  return useMemo(() => resolveSectionFrame(source, {
    planeTransform: () => null,
    faceFrame: () => null,
    mateRefFrame: () => (anchor?.kind === 'plane' ? { normal: anchor.axis, point: anchor.point } : null),
  }), [source, anchor])
}
