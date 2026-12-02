// The ended-final refusal note (phase 5): the flat is computed on request, so a
// refusal lands at that request first. The next build's End row carries the
// same sentence as a yellow note, which is the only place the tree can show it
// without adding a document field or a stored warning.
//
// The cache is runtime only, keyed by body id and the seed the request used. A
// successful request clears it; a later edit that changes the seed cannot read
// the older note.

const notes = new Map<string, { seed: string; text: string }>()

function seedKey(seed: unknown): string {
  return JSON.stringify(seed)
}

export function rememberFinalFlatRefusal(bodyId: string, seed: unknown, text: string): void {
  notes.set(bodyId, { seed: seedKey(seed), text })
}

export function clearFinalFlatRefusal(bodyId: string): void {
  notes.delete(bodyId)
}

/** The refusal sentence for this body at this seed, if the last request
 *  refused and the body has not been recognized since. */
export function finalFlatRefusalNote(bodyId: string, seed: unknown): string | undefined {
  const note = notes.get(bodyId)
  return note !== undefined && note.seed === seedKey(seed) ? note.text : undefined
}

/** @internal test-only: drop every cached refusal. */
export function clearFinalFlatNotesForTest(): void {
  notes.clear()
}
