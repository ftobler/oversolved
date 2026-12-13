// The workspace names the app already holds, readable synchronously so the
// breadcrumb can name a warm route on its first paint. IndexedDB stays the only
// source of truth: this is a mirror, not a cache with a lifetime. Renames and
// duplicates overwrite their entry where they happen, and a purged workspace
// leaves an entry behind that no route can resolve, so there is nothing to evict.
//
// No revision machinery of its own: a reader that must see a change re-checks on
// the store revision it already subscribes to.
const names = new Map<string, string>()

// Every verb that mints or reads a name seeds it here before the route that
// needs it can render.
export function seedName(workspace: string, name: string): void {
  names.set(workspace, name)
}

export function getName(workspace: string): string | undefined {
  return names.get(workspace)
}

// Module state outlives one test's DOM, so the suite clears it between cases.
export function clearNameCache(): void {
  names.clear()
}
