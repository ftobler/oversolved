// The host's in-memory view of the anchor resolution tables, one per
// (source, generation). Rust owns the authoritative table it derives against;
// this copy is what lets the host decide which anchors a cached projection
// already answered, and what to write back beside the DVP bytes. A cached view
// with an unanswered anchor costs one resolve-only Worker job, whose answers
// are written back to that cache entry.

import type { DrawingResolutionRow } from './engine'

function tableKey(sourceDocId: string, generation: string): string {
  return `${sourceDocId}\u0000${generation}`
}

export class ResolutionTableSet {
  private readonly tables = new Map<string, Map<string, DrawingResolutionRow>>()

  /** Merge one job's answers. A later answer for the same query wins, matching
   *  the engine's own merge rule. */
  merge(sourceDocId: string, generation: string, rows: readonly DrawingResolutionRow[]): DrawingResolutionRow[] {
    const key = tableKey(sourceDocId, generation)
    let table = this.tables.get(key)
    if (!table) {
      table = new Map()
      this.tables.set(key, table)
    }
    for (const row of rows) table.set(row.query, row)
    return this.rows(sourceDocId, generation)
  }

  rows(sourceDocId: string, generation: string): DrawingResolutionRow[] {
    return [...(this.tables.get(tableKey(sourceDocId, generation))?.values() ?? [])]
  }

  // The queries of `anchors` the table has no answer for, deduped in order.
  missing(sourceDocId: string, generation: string, anchors: readonly string[]): string[] {
    const table = this.tables.get(tableKey(sourceDocId, generation))
    const out: string[] = []
    const seen = new Set<string>()
    for (const query of anchors) {
      if (seen.has(query) || table?.has(query)) continue
      seen.add(query)
      out.push(query)
    }
    return out
  }

}
