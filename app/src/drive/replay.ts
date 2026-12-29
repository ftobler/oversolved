// Journal replay: apply a repro's recorded mutations in order to a fresh
// session and verify every step landed on the recorded hashes. The caller owns
// the session and the baseline load (the CLI and the gated suites share this
// loop); this module owns the verification contract: each step's before-hash
// must chain onto the running doc, its apply must succeed, and its after-hash
// must match the recorded one, all measured synchronously right after the
// apply and BEFORE the step's solve settles. Hashing before the settle is what
// makes record and replay compare the same authored, pre-write-back state;
// settling after the hash lets the next step start from the same baked state
// the recording saw. A version-3 payload's entry hashes cover the authored
// projection (no `initial`, no `part_style`), so even a replay that settles
// between entries chains exactly; versions 1 and 2 hashed the whole document.
// A divergence stops the replay and is reported with both
// hashes, so a non-reproduction is a precise fact, not a silent failure.
//
// Replay installs the recorded seed for its duration (restoring the previous
// source afterwards), because a recorded mutation may not embed every id it
// needs: the sugar handlers (add_rect, add_ngon) mint entities and constraints
// internally. A version-1 entry mints under the repro's top-level seed; a
// version-2 entry carries the seed its script step minted under, and replay
// installs it at that entry without deriving it again from a document replay
// may only reach later. Each entry also carries the source position it started
// from, so replay seeks there before applying; ids the recording minted outside
// the session (UI feature ids) advanced that position without being replayed,
// and the seek steps over them. Entries of one step share a seed and continue
// its sequence: the source is only replaced when the recorded seed changes.

import type { PartDoc, Mutation } from '@/types/cad'
import type { OpenedResult, Result } from '@/session/result'
import { setIdSource, getIdSource } from '@/utils/yamlMutations'
import { DRIVE_ID_SEED, seededIdSource } from './seededIds'
import { authoredHashOf, docHashOf } from './docHash'
import { validateMutation } from './mutationCatalog'
import type { DrawingReproPayload, AssemblyReproPayload, ReproPayload } from './journal'

// The largest source position a payload may seek to. A session's journal holds
// at most JOURNAL_CAPACITY entries and one apply mints a few hundred steps at
// most, so a million is orders above any real recording; anything past it (or
// non-finite) is hostile input, and seeking there would spin the generator
// loop instead of failing.
const MAX_REPLAY_MINT_INDEX = 1_000_000

export interface ReplayStepResult {
  index: number
  kind: 'mutation' | 'batch'
  label?: string
  ok: boolean
  expectedBeforeHash: string
  actualBeforeHash: string | null
  expectedHash: string
  actualHash: string | null
  error?: { code: string; message: string }
}

export interface ReplayOutcome {
  ok: boolean
  // The hash of the doc before the first replayed mutation; compared against
  // the repro's own baseline hash.
  baselineHash: string | null
  expectedBaselineHash: string
  steps: ReplayStepResult[]
  finalHash: string | null
}

// The session-shaped executor. Structural, so the CLI's DocSession satisfies it
// without a cast and a test can pass a minimal double. The engine hash
// accessors are optional: a live session reads the Rust engine, a double or an
// older host falls back to hashing `getDoc()` with the TypeScript functions.
export interface ReplaySession {
  getDoc(): PartDoc | null
  execute(mutation: Mutation): Result
  executeGroup(mutations: Mutation[]): Result
  docHash?(): string | null
  authoredHash?(): string | null
  /** Stops the settle's write-back from removing empty projections on its own:
   *  the journal holds an entry for each removal the recording made. */
  holdDerivedRemovals?(held: boolean): void
  /** Transaction seams used to replay a recorded placement gesture through
   *  the same open placement the live session had. A double may omit them;
   *  placement entries then replay as plain applies. */
  begin?(kind: 'placement', opts?: { adopt?: readonly string[] }): OpenedResult
  commit?(id: string): Result
}

/** The drawing engine operations a replay needs. Structural, so the wasm
 *  handle satisfies it without a cast and a test can pass a small double. */
export interface DrawingReplayEngine {
  hash(): string
  idCursor(): number
  reseed(seed: number): void
  execute(mutation: unknown): { ok: boolean; code?: string; message?: string }
}

/** One engine-journal entry, shared by the drawing and assembly payloads. A
 *  `seed` of null or undefined means the recording installed no new source at
 *  that entry. */
export interface EngineJournalStep {
  id_cursor: number
  id_cursor_after?: number
  seed?: number | null
  docHashBefore: string
  docHashAfter: string
}

/** The engine seams both engine journals replay through. A journal whose
 *  entries never start at the seed origin (a re-baselined assembly journal)
 *  needs `seek`; a drawing's entries always start where its own reseed left the
 *  source, so it passes none. */
export interface EngineReplayEngine<E extends EngineJournalStep> {
  hash(): string
  idCursor(): number
  reseed(seed: number): void
  seek?(index: number): void
  /** The drawing journal opens one seed per entry, so its recording always
   *  starts a source; an assembly entry inside a step continues the previous
   *  entry's sequence. */
  reseedEach?: boolean
  apply(entry: E): { ok: boolean; code?: string; message?: string }
}

/** The id-source state at a re-baselined journal's baseline. A fresh replay
 *  engine starts at its open seed and cursor 0; an assembly baseline may have
 *  been recorded after an undo or clear, at a nonzero cursor. */
export interface EngineReplayBaseline {
  seed: number | null
  idCursor: number
}

export interface EngineReplayStepResult {
  index: number
  ok: boolean
  expectedBeforeHash: string
  actualBeforeHash: string
  expectedHash: string
  actualHash: string
  error?: { code: string; message: string }
}

export interface EngineReplayOutcome {
  ok: boolean
  baselineHash: string
  expectedBaselineHash: string
  steps: EngineReplayStepResult[]
  finalHash: string
}

export type DrawingReplayStepResult = EngineReplayStepResult
export type DrawingReplayOutcome = EngineReplayOutcome
export type AssemblyReplayStepResult = EngineReplayStepResult
export type AssemblyReplayOutcome = EngineReplayOutcome

/**
 * Replay an engine journal: each entry's before hash must match the running
 * engine, its apply must succeed and its after hash must match the recording.
 * The engine has no solve write-back, so unlike a part replay there is no
 * settle between entries and no authored/whole-document distinction. The
 * drawing and assembly journals share this loop; only the apply seam differs.
 */
function replayEngineJournal<E extends EngineJournalStep>(
  repro: { docHash: string; journal: readonly E[] },
  engine: EngineReplayEngine<E>,
  baseline?: EngineReplayBaseline,
): EngineReplayOutcome {
  const steps: EngineReplayStepResult[] = []
  // Install the recorded baseline source state before the first entry. A
  // drawing passes none (its first entry reseeds to a cursor 0); an assembly
  // that was re-baselined after an undo or clear may start past the origin.
  let activeSeed: number | null = null
  if (baseline !== undefined) {
    const baselineSeed = baseline.seed
    const seedOk = baselineSeed === null
      || (Number.isInteger(baselineSeed) && baselineSeed >= 0 && baselineSeed <= 0xffffffff)
    if (!seedOk || !Number.isInteger(baseline.idCursor) || baseline.idCursor < 0) {
      return {
        ok: false,
        baselineHash: engine.hash(),
        expectedBaselineHash: repro.docHash,
        steps: [{
          index: 0,
          ok: false,
          expectedBeforeHash: repro.docHash,
          actualBeforeHash: engine.hash(),
          expectedHash: repro.docHash,
          actualHash: engine.hash(),
          error: {
            code: 'invalid-baseline',
            message: `the baseline seed/cursor (${String(baselineSeed)}, ${String(baseline.idCursor)}) is not a uint32/position pair`,
          },
        }],
        finalHash: engine.hash(),
      }
    }
    if (baselineSeed !== null) engine.reseed(baselineSeed)
    if (engine.idCursor() !== baseline.idCursor) engine.seek?.(baseline.idCursor)
    activeSeed = baselineSeed
  }
  const baselineHash = engine.hash()
  let ok = baselineHash === repro.docHash
  if (ok) {
    for (let index = 0; index < repro.journal.length; index++) {
      const entry = repro.journal[index]
      const expectedBefore = entry.docHashBefore
      const actualBefore = engine.hash()
      if (actualBefore !== expectedBefore) {
        steps.push({
          index,
          ok: false,
          expectedBeforeHash: expectedBefore,
          actualBeforeHash: actualBefore,
          expectedHash: entry.docHashAfter,
          actualHash: actualBefore,
        })
        ok = false
        break
      }
      // A payload read from disk is external input: a seed outside the uint32
      // space addresses no generator this engine can install.
      const seed = entry.seed
      if (seed !== undefined && seed !== null
        && (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)) {
        steps.push({
          index,
          ok: false,
          expectedBeforeHash: expectedBefore,
          actualBeforeHash: actualBefore,
          expectedHash: entry.docHashAfter,
          actualHash: actualBefore,
          error: { code: 'invalid-seed', message: `entry ${index} seed ${String(seed)} is not a uint32` },
        })
        ok = false
        break
      }
      // Reseed only when the recording changed sources, unless this journal
      // reseeds every entry. Entries of one assembly step share its seed and
      // continue its sequence, so reseeding every entry would rewind the cursor
      // a second minting apply had advanced.
      if (seed !== undefined && seed !== null
        && (engine.reseedEach === true || seed !== activeSeed)) {
        engine.reseed(seed)
        activeSeed = seed
      }
      const cursor = entry.id_cursor
      if (!Number.isInteger(cursor) || cursor < 0 || engine.idCursor() !== cursor) {
        if (Number.isInteger(cursor) && cursor >= 0 && engine.seek !== undefined) {
          engine.seek(cursor)
        } else {
          steps.push({
            index,
            ok: false,
            expectedBeforeHash: expectedBefore,
            actualBeforeHash: actualBefore,
            expectedHash: entry.docHashAfter,
            actualHash: actualBefore,
            error: {
              code: 'invalid-cursor',
              message: `entry ${index} starts at id cursor ${String(entry.id_cursor)} but the engine is at ${engine.idCursor()}`,
            },
          })
          ok = false
          break
        }
      }
      let result: { ok: boolean; code?: string; message?: string }
      try {
        result = engine.apply(entry)
      } catch (e) {
        steps.push({
          index,
          ok: false,
          expectedBeforeHash: expectedBefore,
          actualBeforeHash: actualBefore,
          expectedHash: entry.docHashAfter,
          actualHash: engine.hash(),
          error: { code: 'thrown', message: e instanceof Error ? e.message : String(e) },
        })
        ok = false
        break
      }
      const actualHash = engine.hash()
      const expectedCursorAfter = entry.id_cursor_after
      const actualCursorAfter = engine.idCursor()
      const cursorOk = expectedCursorAfter === undefined
        ? true
        : Number.isInteger(expectedCursorAfter) && expectedCursorAfter >= 0 && actualCursorAfter === expectedCursorAfter
      const stepOk = result.ok && actualHash === entry.docHashAfter && cursorOk
      const error = !result.ok
        ? { code: result.code ?? 'refused', message: result.message ?? 'refused' }
        : !cursorOk
          ? {
              code: 'invalid-cursor-after',
              message: `entry ${index} ended at id cursor ${actualCursorAfter}, recorded ${String(expectedCursorAfter)}`,
            }
          : undefined
      steps.push({
        index,
        ok: stepOk,
        expectedBeforeHash: expectedBefore,
        actualBeforeHash: actualBefore,
        expectedHash: entry.docHashAfter,
        actualHash,
        ...(error !== undefined && { error }),
      })
      if (!stepOk) {
        ok = false
        break
      }
    }
  }
  return {
    ok,
    baselineHash,
    expectedBaselineHash: repro.docHash,
    steps,
    finalHash: engine.hash(),
  }
}

/** Replay a recorded drawing through its own engine. */
export function replayDrawingJournal(
  repro: DrawingReproPayload,
  engine: DrawingReplayEngine,
): DrawingReplayOutcome {
  return replayEngineJournal(repro, {
    hash: () => engine.hash(),
    idCursor: () => engine.idCursor(),
    reseed: seed => engine.reseed(seed),
    reseedEach: true,
    apply: entry => engine.execute(entry.mutation),
  })
}

/** The assembly session operations a replay needs. Structural, so the live
 *  AssemblySession satisfies it without a cast and a test can pass a double. */
export interface AssemblyReplaySession {
  docHash(): string
  idCursor(): number
  reseed(seed: number): void
  seekId(index: number): void
  oneShot(mutation: unknown): boolean
  // A journal entry whose mutation is an array is a group apply, replayed as
  // one entry like the recording.
  oneShotGroup(mutations: unknown[]): boolean
}

/**
 * Replay a recorded assembly: restore the baseline's id source state, then
 * apply each entry as its own one-shot under the recorded seed and verify its
 * before/after hashes and cursors. A refusal throws and is that step's error.
 */
export function replayAssemblyJournal(
  repro: AssemblyReproPayload,
  session: AssemblyReplaySession,
): AssemblyReplayOutcome {
  return replayEngineJournal(repro, {
    hash: () => session.docHash(),
    idCursor: () => session.idCursor(),
    reseed: seed => session.reseed(seed),
    seek: index => session.seekId(index),
    apply: (entry) => {
      if (Array.isArray(entry.mutation)) session.oneShotGroup(entry.mutation)
      else session.oneShot(entry.mutation)
      return { ok: true }
    },
  }, { seed: repro.seed, idCursor: repro.idCursor })
}

export async function replayJournal(
  repro: ReproPayload,
  session: ReplaySession,
  settle?: () => Promise<void> | void,
): Promise<ReplayOutcome> {
  const hashDoc = (): string | null => {
    if (session.docHash) return session.docHash()
    const doc = session.getDoc()
    return doc ? docHashOf(doc) : null
  }
  // A version-3 entry hash covers the authored projection, because the solve
  // write-back between entries changes `initial` and `part_style`; versions 1
  // and 2 hashed the whole document. The baseline and the final hash stay the
  // full document hash for both, so they compare with a reply's docHash. The
  // engine's authored hash is the same value (phase 1 parity) and is read at
  // the same seam the recording read it.
  const hashEntryDoc = repro.version === 3
    ? (): string | null => {
        if (session.authoredHash) return session.authoredHash()
        const doc = session.getDoc()
        return doc ? authoredHashOf(doc) : null
      }
    : hashDoc
  const previousSource = getIdSource()
  // A payload read from disk is external input: a missing seed falls back to
  // the constant, the best a hand-written payload can do.
  const seed = typeof repro.seed === 'number' && Number.isFinite(repro.seed) ? repro.seed : DRIVE_ID_SEED
  const fallbackSource = seededIdSource(seed)
  // The seed the active source was installed for; null means the fallback.
  let activeStepSeed: number | null = null
  let source = fallbackSource
  setIdSource(source)
  session.holdDerivedRemovals?.(true)
  let openPlacement: string | null = null
  let placementToken: string | undefined
  const closePlacement = (): void => {
    if (openPlacement !== null) {
      session.commit?.(openPlacement)
      openPlacement = null
    }
  }
  const placementAdoptsFrom = (start: number, token: string): string[] => {
    // Every entry of the gesture names its row on a value or property write;
    // adopting them opens the gesture over rows an insert did not create.
    const ids = new Set<string>()
    for (let index = start; index < repro.journal.length; index++) {
      const entry = repro.journal[index]
      if (entry.placement !== token) break
      const payloads = Array.isArray(entry.payload) ? entry.payload : [entry.payload]
      for (const payload of payloads) {
        if (typeof payload !== 'object' || payload === null) continue
        const row = payload as { constraintId?: unknown; id?: unknown }
        if (typeof row.constraintId === 'string') ids.add(row.constraintId)
        if (typeof row.id === 'string' && (payload as { type?: unknown }).type === 'add_constraint') {
          ids.add(row.id)
        }
      }
    }
    return [...ids]
  }
  const syncPlacement = (token: string | undefined, index: number): void => {
    if (token === placementToken) return
    closePlacement()
    placementToken = token
    if (token !== undefined && session.begin !== undefined) {
      const adopt = placementAdoptsFrom(index, token)
      const opened = session.begin('placement', adopt.length > 0 ? { adopt } : {})
      if (opened.ok) openPlacement = opened.id
    }
  }
  try {
    const baselineHash = hashDoc()
    const steps: ReplayStepResult[] = []
    let ok = baselineHash === repro.docHash
    if (ok) {
      for (let index = 0; index < repro.journal.length; index++) {
        const entry = repro.journal[index]
        // A payload read from disk is external input. A non-finite or absurd
        // mintIndex would hang the seek loop, so it is a loud step failure
        // rather than a clamp: a payload that lies about its position cannot
        // replay, and saying so beats stalling.
        const mintIndex = entry.mintIndex
        if (mintIndex !== undefined
          && (!Number.isInteger(mintIndex) || mintIndex < 0 || mintIndex > MAX_REPLAY_MINT_INDEX)) {
          steps.push({
            index,
            kind: entry.kind,
            ...(entry.label !== undefined && { label: entry.label }),
            ok: false,
            expectedBeforeHash: entry.docHashBefore,
            actualBeforeHash: hashEntryDoc(),
            expectedHash: entry.docHashAfter,
            actualHash: null,
            error: { code: 'invalid-mint-index', message: `entry ${index} mintIndex ${String(mintIndex)} is out of range` },
          })
          ok = false
          break
        }
        // A recorded step seed is external input too, and it addresses the same
        // generator: a value outside the uint32 space is a lying payload.
        const stepSeed = entry.seed
        if (stepSeed !== undefined
          && (typeof stepSeed !== 'number' || !Number.isInteger(stepSeed) || stepSeed < 0 || stepSeed > 0xffffffff)) {
          steps.push({
            index,
            kind: entry.kind,
            ...(entry.label !== undefined && { label: entry.label }),
            ok: false,
            expectedBeforeHash: entry.docHashBefore,
            actualBeforeHash: hashEntryDoc(),
            expectedHash: entry.docHashAfter,
            actualHash: null,
            error: { code: 'invalid-seed', message: `entry ${index} seed ${String(stepSeed)} is not a uint32` },
          })
          ok = false
          break
        }
        const actualBeforeHash = hashEntryDoc()
        if (actualBeforeHash !== entry.docHashBefore) {
          steps.push({
            index,
            kind: entry.kind,
            ...(entry.label !== undefined && { label: entry.label }),
            ok: false,
            expectedBeforeHash: entry.docHashBefore,
            actualBeforeHash,
            expectedHash: entry.docHashAfter,
            actualHash: null,
          })
          ok = false
          break
        }
        // A repro read from disk is external input: validate every payload
        // before the cast/apply so a malformed entry reports the mutation
        // refusal, not a bare hash mismatch after a silent no-op.
        const payloads = Array.isArray(entry.payload) ? entry.payload : [entry.payload]
        const validated: Mutation[] = []
        let invalidPayload: { code: string; message: string } | null = null
        for (const [payloadIndex, payload] of payloads.entries()) {
          const validation = validateMutation(payload, { allowInternal: true })
          if (!validation.ok) {
            const where = Array.isArray(entry.payload)
              ? `entry ${index} payload ${payloadIndex}`
              : `entry ${index}`
            invalidPayload = {
              code: validation.error.code,
              message: `${where}: ${validation.error.message}`,
            }
            break
          }
          validated.push(validation.mutation)
        }
        if (invalidPayload) {
          steps.push({
            index,
            kind: entry.kind,
            ...(entry.label !== undefined && { label: entry.label }),
            ok: false,
            expectedBeforeHash: entry.docHashBefore,
            actualBeforeHash,
            expectedHash: entry.docHashAfter,
            actualHash: hashEntryDoc(),
            error: invalidPayload,
          })
          ok = false
          break
        }
        // Switch sources only when the recorded seed changes. A step may make
        // several applies that share one seed and continue its sequence, so
        // resetting the generator per entry would replay a different sequence.
        if (stepSeed !== undefined && stepSeed !== activeStepSeed) {
          source = seededIdSource(stepSeed)
          activeStepSeed = stepSeed
          setIdSource(source)
        } else if (stepSeed === undefined && activeStepSeed !== null) {
          // A legacy entry after a step-seeded one: resume the payload's own
          // generation sequence, which the step entries did not consume.
          source = fallbackSource
          activeStepSeed = null
          setIdSource(source)
        }
        // Resume the active id sequence where the recording started this
        // apply; ids minted outside the session since the last entry are not
        // replayed and the seek steps over them.
        if (mintIndex !== undefined) source.seek(mintIndex)
        // Consecutive entries recorded inside one placement reopen that same
        // gesture: its opening snapshot is what a live value write resets to.
        syncPlacement(entry.placement, index)
        let result: Result
        try {
          result = Array.isArray(entry.payload)
            ? session.executeGroup(validated)
            : session.execute(validated[0])
        } catch (e) {
          steps.push({
            index,
            kind: entry.kind,
            ...(entry.label !== undefined && { label: entry.label }),
            ok: false,
            expectedBeforeHash: entry.docHashBefore,
            actualBeforeHash,
            expectedHash: entry.docHashAfter,
            actualHash: hashEntryDoc(),
            error: { code: 'thrown', message: e instanceof Error ? e.message : String(e) },
          })
          ok = false
          break
        }
        // Hash before settling: the recorded hash is the authored state, and
        // the settle below bakes solved geometry for the next step.
        const actualHash = hashEntryDoc()
        const stepOk = result.ok && actualHash === entry.docHashAfter
        steps.push({
          index,
          kind: entry.kind,
          ...(entry.label !== undefined && { label: entry.label }),
          ok: stepOk,
          expectedBeforeHash: entry.docHashBefore,
          actualBeforeHash,
          expectedHash: entry.docHashAfter,
          actualHash,
          ...(result.ok ? {} : { error: { code: result.code, message: result.message } }),
        })
        if (!stepOk) {
          ok = false
          break
        }
        if (settle) await settle()
      }
      closePlacement()
    }
    return {
      ok,
      baselineHash: baselineHash,
      expectedBaselineHash: repro.docHash,
      steps,
      finalHash: hashDoc(),
    }
  } finally {
    closePlacement()
    session.holdDerivedRemovals?.(false)
    setIdSource(previousSource)
  }
}
