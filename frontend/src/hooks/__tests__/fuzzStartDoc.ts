// The session fuzz start document's own build. The union document carries many
// dangling picks by design, but it must still produce at least one body: the
// ratchet used to replay every seed over an empty build (the sole extrude named
// an open sketch from another example plus one no example authored), so the
// body-dependent invariants, the mesh-reuse oracle first among them, stayed
// cold while the suite reported green. This preflight judges the start document,
// never a sequence's final state, because a seed that deletes the only body is
// a legitimate run.
import type { PartDoc } from '@/types/cad'
import type { BuildResponse } from '@/kernel/builderTypes'
import { finalLivePartIds, solveLocally } from '@/kernel/solveLocally'
import { initialFuzzDoc } from './fuzzHarness'

/** A full headless build of `doc`; null when OCC is unavailable. */
export async function buildStartDoc(doc: PartDoc = initialFuzzDoc()): Promise<BuildResponse | null> {
  // bypassCache makes the preflight a full build even though it runs between
  // seeds whose caches the cross-solve checkpoint store still holds.
  return solveLocally(doc as unknown as Record<string, unknown>, { bypassCache: true })
}

/** The live part ids a completed build holds. */
export function partIdsOf(response: BuildResponse): string[] {
  return finalLivePartIds(response) ?? []
}

/** The live part ids the build holds; null when OCC is unavailable. */
export async function startDocPartIds(doc: PartDoc = initialFuzzDoc()): Promise<string[] | null> {
  const response = await buildStartDoc(doc)
  if (response === null) return null
  return partIdsOf(response)
}

/** The exception a feature reported, or null when it solved. */
export function featureException(response: BuildResponse, featureId: string): string | null {
  const result = response.result[featureId] as { exception?: unknown } | undefined
  return typeof result?.exception === 'string' ? result.exception : null
}
