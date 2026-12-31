// The first free default name for a document whose name was left blank:
// `part 1`, `assembly 1` or `drawing 1`, taking the lowest number whose
// candidate string is not already taken. Availability is by exact candidate
// string, case-insensitive after trimming, against every name in scope
// regardless of kind -- display names are what the list shows, so a name
// blocks a number even when it belongs to another kind. Existing names are
// never parsed for numbers; candidates are tested one by one from 1 upward.
export function defaultDocName(
  kind: 'part' | 'assembly' | 'drawing',
  existingNames: Iterable<string>,
): string {
  const taken = new Set<string>()
  for (const name of existingNames) taken.add(name.trim().toLowerCase())
  for (let n = 1; ; n++) {
    const candidate = `${kind} ${n}`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
}
