// The stored face query a selection id names, or null when it names something
// else (a body, an edge, a vertex, an entity). Shared by the page's feature
// commands and the Convert command spec, so the "armed with a face" rule has
// one spelling.

import { parseQuery } from '@/utils/query'
import { isEdgeRestriction, isFaceRestriction } from '@/kernel/occ/primitives'
import { parseTopoFallbackQuery, stripSelectionWrapper } from './selectionId'

/**
 * `?`-ancestry ids carry the OCC surface type as the type restriction; `face:`
 * wrappers (owner attribution) unwrap to the inner wire query, which resolves.
 * A topo-fallback `@<bodyId>/face/<idx>` ref is returned verbatim, but only the
 * on-face plane resolves it (resolveFaceProfile reads it by index); the
 * delete_face leaf resolves construction only (the UUID tier then stable
 * ancestry), so such a pick lands in its unresolved_faces instead of healing. A
 * whole-body pick (`@body_...`) names no face and returns null.
 */
export function faceSelectionQuery(id: string): string | null {
  if (id.startsWith('?')) {
    try {
      const q = parseQuery(id)
      return q.kind === 'ancestry' && isFaceRestriction(q.typeRestriction) ? stripSelectionWrapper(id) : null
    } catch {
      return null
    }
  }
  if (id.startsWith('face:')) return stripSelectionWrapper(id)
  if (parseTopoFallbackQuery(id)?.kind === 'face') return stripSelectionWrapper(id)
  return null
}

/** The stored edge query a selection id names, or null when it names something
 *  else. The edge-flange command arms from an edge selection; the leaf repeats
 *  the outline test because a hand-written document skips the pick gate. */
export function edgeSelectionQuery(id: string): string | null {
  if (id.startsWith('?')) {
    try {
      const q = parseQuery(id)
      return q.kind === 'ancestry' && isEdgeRestriction(q.typeRestriction) ? stripSelectionWrapper(id) : null
    } catch {
      return null
    }
  }
  if (id.startsWith('edge:')) return stripSelectionWrapper(id)
  if (parseTopoFallbackQuery(id)?.kind === 'edge') return stripSelectionWrapper(id)
  return null
}
