// Translating a pick into a section plane source. Kept out of the dispatcher and
// the chip so the "which picks may name a section plane" rule is testable
// without a canvas or an ID buffer. The assembly's half is
// `assemblySectionPick.ts`, apart so the part editor does not load the anchors.
import { FACE_LAYER_NAME, PLANE_LAYER_NAME } from '@/picking/layerNames'
import type { BuiltinSectionPlaneId, SectionPlaneSource } from '@/viewport/sectionTypes'

/**
 * The only layers an armed section pick may resolve from. An edge, vertex or
 * sketch curve is nearer to the cursor than the face pixel it borders, so
 * letting them compete made a click a few pixels from a face edge resolve to
 * the edge and silently abandon the pick.
 */
export const SECTION_PICK_LAYERS: ReadonlySet<string> = new Set([FACE_LAYER_NAME, PLANE_LAYER_NAME])

/** The consumed layers an armed section pick is allowed to see. */
export function sectionPickLayers(consumed: ReadonlySet<string>): ReadonlySet<string> {
  return new Set([...SECTION_PICK_LAYERS].filter(layer => consumed.has(layer)))
}

// The builtin reference planes are not solve results, so a pick on one has to
// become a builtin source rather than a query that would not resolve.
const BUILTIN_PLANE_QUERIES: Readonly<Record<string, BuiltinSectionPlaneId>> = {
  builtin_plane_front: 'front',
  builtin_plane_top: 'top',
  builtin_plane_right: 'right',
}

/**
 * The part editor's source for one selection id. A user plane's selection id is
 * `@<featureId>` while the solve result is keyed by the bare feature id, so
 * `isPlane` decides which of the two an `@` id is; everything else is a face
 * query, kept with the primitive that was clicked. Whether the source resolves
 * is the frame lookup's answer, not this one's.
 */
export function sectionSourceFromSelection(
  id: string,
  pickKey: string | undefined,
  isPlane: (featureId: string) => boolean,
): SectionPlaneSource {
  const name = id.replace(/^@/, '')
  const builtin = BUILTIN_PLANE_QUERIES[name]
  if (builtin) return { kind: 'builtin', id: builtin }
  if (isPlane(name)) return { kind: 'query', query: name }
  return { kind: 'query', query: id, ...(pickKey !== undefined && { pickKey }) }
}

/** The selection id a part source was picked by, or null when the source is not
 *  a part pick: what the chip holds, highlights and labels. */
export function sectionSelectionId(source: SectionPlaneSource): string | null {
  if (source.kind !== 'query') return null
  return source.query.startsWith('@') || source.query.startsWith('?') ? source.query : `@${source.query}`
}
