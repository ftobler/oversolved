// @vitest-environment node
//
// The assembly journal at the session seam, with no OCC: a step that lands two
// minting applies leaves the id source past the origin, and the replay must
// continue that sequence instead of rewinding it at every entry.

import { describe, it, expect } from 'vitest'
import type { AssemblyDoc } from '@/types/cad'
import { AssemblySession } from '@/session/assemblySession'
import { AssemblyJournal } from '../journal'
import { replayAssemblyJournal } from '../replay'
import { emptyDriveAssemblyDoc } from '../headlessAssembly'

// One assembly part instance with only its handle spelled: the reducer mints
// the feature id, which is the draw that advances the cursor.
function addPart(handle: string): Record<string, unknown> {
  return { type: 'add_part', docId: 'part-a', docRev: 0, handle }
}

describe('the assembly journal replay', () => {
  it('continues a nonzero cursor across the applies of one seed', () => {
    const journal = new AssemblyJournal()
    const session = new AssemblySession(undefined, journal)
    const opened = session.open(emptyDriveAssemblyDoc(), { seed: 7 })
    expect(opened.ok).toBe(true)
    session.reseed(7)
    session.oneShot(addPart('a'))
    session.oneShot(addPart('b'))
    const repro = journal.repro()
    expect(repro).not.toBeNull()
    expect(repro!.journal).toHaveLength(2)
    expect(repro!.journal[0].id_cursor).toBe(0)
    expect(repro!.journal[1].id_cursor, 'the second apply did not mint').toBeGreaterThan(0)
    session.close()

    const fresh = new AssemblySession()
    const reopened = fresh.open(repro!.doc as AssemblyDoc)
    expect(reopened.ok).toBe(true)
    try {
      const replay = replayAssemblyJournal(repro!, fresh)
      expect(replay.ok).toBe(true)
      expect(replay.steps.map(step => step.ok)).toEqual([true, true])
      expect(replay.finalHash).toBe(repro!.journal[1].docHashAfter)
    } finally {
      fresh.close()
    }
  })

  it('restores the baseline seed and cursor after a rewind re-baseline', () => {
    const journal = new AssemblyJournal()
    const session = new AssemblySession(undefined, journal)
    const opened = session.open(emptyDriveAssemblyDoc(), { seed: 7 })
    expect(opened.ok).toBe(true)
    session.reseed(7)
    session.oneShot(addPart('a'))
    expect(session.undo()).toBe(true)
    session.oneShot(addPart('b'))
    const repro = journal.repro()
    expect(repro).not.toBeNull()
    // The rewind re-baselined the journal at a cursor the engine did not
    // rewind, so the payload names the seed and cursor it starts from.
    expect(repro!.journal[0].id_cursor).toBeGreaterThan(0)
    session.close()

    const fresh = new AssemblySession()
    const reopened = fresh.open(repro!.doc as AssemblyDoc)
    expect(reopened.ok).toBe(true)
    try {
      const replay = replayAssemblyJournal(repro!, fresh)
      expect(replay.ok).toBe(true)
    } finally {
      fresh.close()
    }
  })
})
