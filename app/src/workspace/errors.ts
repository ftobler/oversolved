// The typed refusal a guarded entry delete throws when something still
// references the entry. The store owns the check; the UI catches this to name
// the live referrers rather than surfacing a generic failure.

export interface EntryReferrer {
  id: string
  name: string
}

export class EntryReferencedError extends Error {
  readonly entry: string
  readonly referrers: EntryReferrer[]

  constructor(entry: string, referrers: EntryReferrer[]) {
    super(`Entry is referenced by ${referrers.length} live ${referrers.length === 1 ? 'entry' : 'entries'}: ${referrers.map(r => r.name).join(', ')}`)
    this.name = 'EntryReferencedError'
    this.entry = entry
    this.referrers = referrers
  }
}

// A restore or purge of an entry that has left the trash, which another tab can
// do behind a listing. Typed so the UI names the item itself: with the row gone
// the store may only know its id.
export class EntryNotInTrashError extends Error {
  readonly entry: string

  constructor(entry: string, message: string) {
    super(message)
    this.name = 'EntryNotInTrashError'
    this.entry = entry
  }
}

// A move the plan refused: the entry is still used in its workspace, it is a
// file, or the target already holds one of the ids that would travel. The
// message is the user-facing reason, naming the entries involved.
export class EntryMoveRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EntryMoveRefusedError'
  }
}
