// Is the source of a projection gone for good, or only not found by this solve?
// A solve cannot tell: a feature that threw, is suppressed, misses its STEP file
// or whose derived part could not be read resolves as little as a deleted one,
// and comes back by itself. The document can: what it no longer holds only an
// undo brings back. Every unclear case answers "not gone".

import type { PartFeature, SketchFeature } from '@/types/cad'
import type { SolveResultsByFeature } from '@/kernel/features/variable'
import { parseQuery } from '@/kernel/query'
import { isClassifierId, isConstructionUuidId } from '@/kernel/queryWire'
import { NEEDS_PICK_STATUS, SKETCH_NEEDS_PLANE_STATUS } from '@/utils/core/sketchStatus'
import { featureIdOfToken } from './pickOrder'

/** The verdicts of a feature that produced nothing this solve. */
const NOT_BUILT: ReadonlySet<string> = new Set([
  'exception', 'suppressed', SKETCH_NEEDS_PLANE_STATUS, NEEDS_PICK_STATUS,
])

/** Whether a `$` source names nothing in its own sketch, not even a derived
 *  member of a face projection. A sub-point ref names its entity. */
function localSourceGone(sketch: SketchFeature, source: string): boolean {
  const parsed = parseQuery(source)
  const names = new Set([source.slice(1), ...(parsed.kind === 'local' ? [parsed.eid] : [])])
  if ((sketch.entities ?? []).some(entity => names.has(entity.id))) return false
  // A member id is `<constraint>.<hash>`, and the member map is a solve fact
  // that may still be empty, so the projection alone is proof enough.
  return !(sketch.constraints ?? []).some(row =>
    row.kind === 'projection' && [...names].some(name => name.startsWith(`${row.id}.`)))
}

const namesFeature = (token: string): boolean =>
  token.startsWith('@') && !isConstructionUuidId(token) && !isClassifierId(token)
  && !token.startsWith('@builtin_')

/**
 * The tokens of a source that say where its element lives: the feature that
 * made it and the body it is on. The rest of an ancestry query is lineage. That
 * may name features the document never had, because a derived part keeps the
 * tokens of its own document, so it decides only when there is nothing else.
 */
function owningTokens(source: string): { tokens: string[]; every: boolean } {
  if (!source.startsWith('?')) return { tokens: [source].filter(namesFeature), every: true }
  const parsed = parseQuery(source)
  const named = parsed.kind === 'ancestry' ? parsed.ancestorIds.filter(namesFeature) : []
  const bare = named.filter(token => !token.includes('/'))
  if (bare.length === 0) return { tokens: named, every: true }
  const creator = bare.find(token => !token.startsWith('@body_'))
  const partTokens = bare.filter(token => token.startsWith('@body_'))
  return { tokens: [...(creator !== undefined ? [creator] : []), ...partTokens], every: false }
}

/** Whether the document no longer holds what `source` of a projection in
 *  `sketch` was taken from. */
export function projectionSourceGone(
  features: readonly PartFeature[],
  sketch: SketchFeature,
  source: string | undefined,
): boolean {
  if (!source) return false
  try {
    if (source.startsWith('$')) return localSourceGone(sketch, source)
    const known = new Set(features.map(feature => feature.id))
    const { tokens, every } = owningTokens(source)
    if (tokens.length === 0) return false
    const absent = (token: string) => featureIdOfToken(token, known) === null
    return every ? tokens.every(absent) : tokens.some(absent)
  } catch {
    return false  // unreadable: it names nothing that could be missing
  }
}

/**
 * Whether every feature `source` names and the document still holds was built
 * by this solve. One that was not may bring the element back even when another
 * feature of the query is gone.
 */
export function namedFeaturesBuilt(
  features: readonly PartFeature[],
  source: string | undefined,
  results: SolveResultsByFeature,
): boolean {
  if (!source || source.startsWith('$')) return true
  const known = new Set(features.map(feature => feature.id))
  try {
    const parsed = source.startsWith('?') ? parseQuery(source) : null
    const tokens = parsed?.kind === 'ancestry' ? parsed.ancestorIds : [source]
    return tokens.filter(namesFeature).every(token => {
      const id = featureIdOfToken(token, known)
      if (id === null) return true
      const status = results[id]?.status
      return typeof status === 'string'
        && !NOT_BUILT.has(status)
    })
  } catch {
    return false
  }
}
