import type { DrawingEngineGroup } from '@/drawing/engine'

// React rewrites dangerouslySetInnerHTML when the prop object is fresh, which
// drops the status titles DrawingCanvas stamps onto its nodes. A group's HTML
// object is kept by key and reused while its rev and markup are unchanged, so
// unrelated rerenders leave the group DOM alone and only changed groups are
// replaced. The cache belongs to one canvas instance, not the module, so
// closing a drawing releases its strings; it is pruned to the live groups, so
// its size is bounded by the groups on screen with no arbitrary cap that
// could evict a live group and lose its stamped titles.
export type GroupHtmlCache = Map<string, { rev: string; svg: string; html: { __html: string } }>

export function stableGroupHtml(cache: GroupHtmlCache, group: DrawingEngineGroup): { __html: string } {
  const cached = cache.get(group.key)
  if (cached !== undefined && cached.rev === group.rev && cached.svg === group.svg) return cached.html
  const html = { __html: group.svg }
  cache.set(group.key, { rev: group.rev, svg: group.svg, html })
  return html
}

export function pruneGroupHtmlCache(cache: GroupHtmlCache, groups: readonly DrawingEngineGroup[]): void {
  const live = new Set(groups.map(group => group.key))
  for (const key of [...cache.keys()]) {
    if (!live.has(key)) cache.delete(key)
  }
}
