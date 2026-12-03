// The host's in-memory view of the anchor resolution tables, one per
// (source, generation). Rust owns the authoritative table it derives against;
// this copy is what lets the host decide which anchors a cached projection
// already answered, and what to write back beside the DVP bytes.
//
// The fresh-pick seed is the self-resolution invariant: a query minted by the
// part's own repository resolves to itself, so a pick that is already current
// needs no Worker trip. A stale query (a view changed underneath it) still needs
// one, which is why a miss can schedule a resolve-only job instead.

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

  /** The fresh-pick seed rows: every query resolves to itself, the invariant a
   *  repository query minted by the same build satisfies. */
  seedFreshPick(queries: readonly string[]): DrawingResolutionRow[] {
    return queries.map(query => ({ query, status: 'resolved', minted: query }))
  }

  forgetSource(sourceDocId: string): void {
    const prefix = `${sourceDocId}\u0000`
    for (const key of [...this.tables.keys()]) {
      if (key.startsWith(prefix)) this.tables.delete(key)
    }
  }

  clear(): void {
    this.tables.clear()
  }
}
