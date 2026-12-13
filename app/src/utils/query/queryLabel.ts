import type { PartFeature } from '@/types/cad'
import { parseQuery } from '@/utils/query'
import { pickName } from './pickName'

// The chip and the kernel name a pick through the same helper, so the label a
// failure prints is the label the chip shows. Re-exported where it has always
// lived for the tests and callers that import it here.
export { extractFeatureId } from './pickName'

function featuresByIdOf(features: readonly PartFeature[]): Record<string, PartFeature> {
  return Object.fromEntries(features.map(f => [f.id, f]))
}

export function queryLabel(
  query: string,
  features: PartFeature[],
  partLabels?: Record<string, string>,
): string {
  if (!query || query === 'None') return 'None'

  // The chip and the kernel share one naming rule, so a label shown on the
  // chip and a label printed in a refusal cannot drift. A pick this document
  // cannot name falls back to the raw string, which is the chip's existing
  // behavior for a malformed ref.
  const named = pickName(query, {
    featuresById: featuresByIdOf(features),
    partLabels,
    // The chip has always shown a ghost ref's id rather than its raw query.
    allowUnknownOwner: true,
  })
  if (named !== null) return named

  try {
    const parsed = parseQuery(query)
    if (parsed.kind === 'local') return parsed.eid
  } catch {
    // A malformed query is better shown verbatim than hidden behind a noun.
  }
  return query
}
