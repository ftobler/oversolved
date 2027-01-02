// Shared baseline-building helpers for the full-doc regression test
// (occ/__tests__/fullDocRegression.test.ts), the corpus generator
// (scripts/regenCorpus.ts) and the folder regression runner
// (src/regressions/run.ts). All must agree on how a live TS body is reduced to
// a frozen golden body; keeping it here single-sources the replay and the regen
// so a drift on one side cannot hide a divergence.

export interface BaselinePart {
  id: string
  created_by: string
  modified_by: string[]
  mesh: { vertices: number[][]; faces: number[][] }
  face_count: number
  edge_count: number
  face_names: string[]
  edge_names: string[]
}

/** Sorted construction UUIDs, nulls dropped, duplicates preserved. A missing or
 *  non-array source becomes an empty list, never undefined. */
function sortedConstructionNames(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  return list.filter((name): name is string => typeof name === "string").sort()
}

/** Reduce a live TS body result to the golden baseline body shape. */
export function buildBaselineBody(bid: string, part: Record<string, unknown>): BaselinePart {
  const mesh = part.mesh as Record<string, unknown> | undefined
  const faceData = (mesh?.face_data ?? []) as Array<{ centroid: number[]; normal: number[] }>
  const edges = (part.edges ?? []) as Record<string, unknown>[]
  return {
    id: bid,
    created_by: (part.created_by as string | undefined) ?? '',
    modified_by: (part.modified_by as string[] | undefined) ?? [],
    mesh: {
      vertices: (mesh?.vertices as number[][]) ?? [],
      faces: (mesh?.faces as number[][]) ?? [],
    },
    face_count: faceData.length,
    edge_count: edges.length,
    face_names: sortedConstructionNames(mesh?.face_uuids),
    edge_names: sortedConstructionNames(part.edge_uuids),
  }
}
