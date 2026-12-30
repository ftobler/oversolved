// @vitest-environment node
//
// The seeded fuzz ratchet for the session/history engine: random mutation and
// undo/redo sequences over the frozen mutation registry, replayed headlessly
// through DocSession with the real mutation handlers. The invariants after
// every step, the undo-all/redo-all round trip at the end, and the PRNG, the
// sequence generator and the start document live in fuzzHarness.ts; this file
// only sizes the runs and pins the regression seeds.
//
// The fake-scheduler half: FUZZ_FAKE_SEEDS and FUZZ_FAKE_STEPS size its long
// run, and it covers the history mechanics on an unprovisioned checkout.
// fuzzRealShard.ts drives the real-kernel ratchet, sized by FUZZ_SEEDS and
// FUZZ_STEPS and split over FUZZ_SHARDS shard files (`just fuzz-session`
// carries all three, and the main gate's `just fuzz` runs it at 200 x 40).
import { describe, it, expect } from 'vitest'
import type { Mutation, PartDoc } from '@/types/cad'
import { stringify } from 'yaml'
import { loadPartDocText } from '@/persistence/docSchema'
import { MAX_UNDO_DEPTH } from '@/config/undoConfig'
import { createFakeSolveScheduler } from '@/session/__tests__/fakeSolveScheduler'
import { makeDoc, makeSketch } from '@/utils/core/testFixture'
import {
  filletUntrimmedEndpointMoved,
  generateSequence,
  generateSessionSequence,
  runFuzzSequence,
  type FuzzStep,
  type FuzzSolver,
} from './fuzzHarness'
import { minimizeSequence } from './fuzzMinimizer'
import { reportFailureDocs } from './fuzzFailureDocs'
import { envInt } from '@/testing/__tests__/envInt'

// The bounded defaults keep the PR gate fast; `just fuzz-session` widens them.
const FAKE_SEEDS = envInt('FUZZ_FAKE_SEEDS', 24)
const FAKE_STEPS = envInt('FUZZ_FAKE_STEPS', 16)

// The real suite loops its seeds inside one test, so its timeout scales with
// the sweep instead of sitting at a fixed wall: 250 ms per (seed, step) over a
// 60 s floor, capped at 30 minutes. The bounded default (4 x 6) allows 66 s
// for a run measured in about a second; a manual sweep grows its own budget.
function seeds(count: number): number[] {
  return Array.from({ length: count }, (_, i) => i)
}

function fakeSolver(): FuzzSolver {
  const scheduler = createFakeSolveScheduler<PartDoc>()
  return { scheduler, settle: () => scheduler.flush() }
}

async function runFake(seed: number, steps: number, options?: Parameters<typeof runFuzzSequence>[2]) {
  return runFuzzSequence(generateSequence(seed, steps), fakeSolver(), options)
}

// The known failing seed: R04 is a designed refusal (dispatching set_rollback
// without pre-syncing the editor store aborts with a rollback-unsynced fault),
// and a seed whose sequence contains that step fails against the real session
// driver when the pre-sync is withheld. The seed is found, not hard-coded: the
// generator draws by index into the registry, so every new mutation type
// reshuffles which seed draws set_rollback (a pinned 15 went stale when
// move/delete face landed). The length is fixed, not the env-sized FAKE_STEPS:
// the minimiser and the repro checks are about the mechanism, and the sequence
// must not change under a long-run override.
const ROLLBACK_FAULT_STEPS = 16
const ROLLBACK_SEED_SEARCH = 200

function hasRollback(steps: readonly FuzzStep[]): boolean {
  return steps.some(step => step.kind === 'mutation' && step.type === 'set_rollback')
}

function rollbackFaultSeed(): number {
  for (let seed = 0; seed < ROLLBACK_SEED_SEARCH; seed++) {
    if (hasRollback(generateSequence(seed, ROLLBACK_FAULT_STEPS))) return seed
  }
  return -1
}

describe('the seeded fuzz ratchet (fake scheduler)', () => {
  it.each(seeds(FAKE_SEEDS))('seed %i replays without a violation', async (seed) => {
    const result = await runFake(seed, FAKE_STEPS)
    reportFailureDocs(seed, result)
    expect(result.violations).toEqual([])
    expect(result.landedSteps).toBeGreaterThan(0)
  })

  // Document isolation is proven inside every run: undo-all lands on the undo
  // stack floor (the start doc when the run never dropped an entry) and
  // redo-all on the newest snapshot, both by deep equality, so no history
  // entry can alias a doc that a later step mutated. This test covers the
  // other direction: a run leaves no state behind for the next one. Minted
  // ids (randomId) differ per run, so docs cannot be compared across runs; a
  // leaked session or history global would move the landed/move counts.
  it('a repeated run lands the same steps and moves on a fresh session', async () => {
    const steps = generateSequence(7, FAKE_STEPS)
    const first = await runFuzzSequence(steps, fakeSolver())
    const second = await runFuzzSequence(steps, fakeSolver())
    expect(first.violations).toEqual([])
    expect(second.violations).toEqual([])
    expect(second.landedSteps).toBe(first.landedSteps)
    expect(second.undoMoves).toBe(first.undoMoves)
    expect(second.redoMoves).toBe(first.redoMoves)
  })
})

// The per-seed cases below already replay every seed in the sweep. Their
// coverage is accumulated here so the whole-sweep assertion can read it instead
// of replaying the same 200 x 40 run a second time inside one test: that duplicate
// run is what hit the 5 s default timeout on a loaded host.
const sessionCoverage = { opened: 0, moves: 0, blocked: 0, cancels: 0, seeds: 0 }

// The session stream runs beside the flat one, not inside it: merging the new
// steps into generateSequence would re-roll every pinned regression seed above.
// Here the same mutation/undo/redo mix is wrapped in unsuppressed sketch
// sessions, which is the shape the session floor exists for.
describe('the seeded session fuzz (fake scheduler)', () => {
  it.each(seeds(FAKE_SEEDS))('session seed %i replays without a violation', async (seed) => {
    const result = await runFuzzSequence(generateSessionSequence(seed, FAKE_STEPS), fakeSolver())
    sessionCoverage.opened += result.sessionsOpened
    sessionCoverage.moves += result.inSessionMoves
    sessionCoverage.blocked += result.floorBlocked
    sessionCoverage.cancels += result.sessionCancels
    sessionCoverage.seeds++
    reportFailureDocs(seed, result)
    expect(result.violations).toEqual([])
  })

  it('opens sessions, moves inside them, hits the floor and cancels some', () => {
    // A seed filter (`-t`) runs only part of the sweep; this is a whole-sweep
    // contract, so judge it only when every seed has contributed.
    if (sessionCoverage.seeds !== FAKE_SEEDS) return
    // Each counter is a rule the generator must keep reaching, not just a
    // session it happened to open: a session that never moves, never hits its
    // floor or never cancels would leave part of the contract unpinned.
    expect(sessionCoverage.opened).toBeGreaterThan(0)
    expect(sessionCoverage.moves).toBeGreaterThan(0)
    expect(sessionCoverage.blocked).toBeGreaterThan(0)
    expect(sessionCoverage.cancels).toBeGreaterThan(0)
  })
})

// Seeds the ratchet keeps pinned under the PR gate, each to its exact length:
// the minimiser's known fault seed and a long mixed sequence. They pin replay
// stability, not the cap: the dedicated cap case below is what proves the cap
// is reached without dropping an entry. A fuzz run that finds a genuine failure
// adds its seed here (with the failing message in the note) before the fix, so
// the fix has a regression test. Every new mutation type re-rolls the sequence:
// clear_pick_field made the old cap pin 29 stop at 47, and adding
// set_constraint_driven re-rolled it again: seed 6 now stops at 47, so the cap
// seed was re-measured to 21, the first one that still reaches 50 with no drop.
// trim_entity re-rolled it once more: seed 21 stops at 49, and seed 2 was then
// the first to reach 50 with no drop. extend_entity and the sheet metal
// mutations, including End and the edge flange, re-rolled it again: seed 13 was
// the first to reach 50 with no drop. set_view_option re-rolled it once more:
// seed 13 stops at 48, and seed 72 is now the first to reach 50 with no drop.
// The hole location mutations re-rolled it again: seed 72 drops an entry, and
// seed 4 is now the first to reach 50 with no drop. The first seed to draw
// set_rollback also moved from 15 to 12. set_part_finish re-rolled it once
// more: seed 4 no longer reaches 50 with no drop, and seed 2 is now the first
// to reach it; the first set_rollback seed stays 12. The named-dimension
// mutations re-rolled it again: seed 2 stops at 48, and seed 4 is now the first
// to reach 50 with no drop; the first set_rollback seed stays 12.
// The derive_part mutations re-rolled it once more: seed 4 stops at 49, and
// seed 50 was then the first to reach 50 with no drop; the first set_rollback
// seed moved from 12 to 22. With the sheet bend mutations also in the merged
// registry, seed 50 stops at 47 and seed 56 is the first to reach 50 with no
// drop; the first set_rollback seed stays 22. The surface mark mutations
// re-rolled it once more: seed 56 stops at 46, and seed 6 is now the first
// to reach 50 with no drop.
const CAP_SEED = 6
const CAP_STEPS = 100

const REGRESSION_SEEDS: readonly { seed: number; steps: number; note: string }[] = [
  {
    seed: 22,
    steps: 16,
    note: 'first sequence reaching set_rollback; the minimiser reduces it to that step',
  },
  {
    seed: CAP_SEED,
    steps: CAP_STEPS,
    note: 'long mixed sequence; first seed measured to reach the 50-entry cap without dropping an entry',
  },
]

describe('the pinned fuzz regressions (fake scheduler)', () => {
  it.each(REGRESSION_SEEDS)('seed $seed ($note) stays fixed', async ({ seed, steps }) => {
    const result = await runFake(seed, steps)
    reportFailureDocs(seed, result)
    expect(result.violations).toEqual([])
  })

  it('the cap pin really reaches the cap without dropping an entry', async () => {
    // The note above is a claim, so it is a ratchet, not prose: if a registry
    // change re-rolls the sequence, this fails instead of leaving a stale note.
    // The seed and length are shared with REGRESSION_SEEDS so the two pins
    // cannot drift apart when a re-roll is measured.
    const result = await runFake(CAP_SEED, CAP_STEPS)
    expect(result.maxUndoDepth).toBe(MAX_UNDO_DEPTH)
    expect(result.droppedEntries).toBe(0)
  })
})

// The cap itself has to bite: sixty always-landing pushes with no undo between
// them overflow a fifty-entry stack by ten. Asserting the drop directly (the
// stack at the cap, ten entries dropped, undo-all landing short of the start
// doc) means removing pushCapped's slice fails here as well as in the per-step
// "undo stack exceeds the cap" guard. The random sweep cannot pin this: with
// undos mixed in, its stack can reach the cap and then shrink without ever
// pushing onto a full stack.
describe('the history cap', () => {
  it('drops the oldest entries once a run pushes past the cap', async () => {
    // delete_feature is the deliberately unguarded no-op (N04): the first step
    // removes ex1 from the union doc, every later step changes nothing and
    // still pushes an entry.
    const steps: FuzzStep[] = Array.from({ length: MAX_UNDO_DEPTH + 10 }, () =>
      ({ kind: 'mutation', type: 'delete_feature' }) as const)

    const result = await runFuzzSequence(steps, fakeSolver())

    expect(result.violations).toEqual([])
    expect(result.landedSteps).toBe(MAX_UNDO_DEPTH + 10)
    expect(result.maxUndoDepth).toBe(MAX_UNDO_DEPTH)
    expect(result.droppedEntries).toBe(10)
    expect(result.undoAllReachedStart).toBe(false)
  })
})

describe('the fillet untrimmed endpoint invariant', () => {
  it('names an untrimmed endpoint that moved and ignores the trimmed ones', () => {
    const doc = makeDoc(makeSketch('sk', {
      entities: [
        { id: 'a', kind: 'line' },
        { id: 'b', kind: 'line' },
      ],
      initial: { a: [0, 0, 10, 0], b: [10, 0, 10, 10] },
      constraints: [],
    }))
    const mutation: Extract<Mutation, { type: 'fillet_corners' }> = {
      type: 'fillet_corners',
      featureId: 'sk',
      radius: 2,
      corners: [{ a: 'a', aVertex: 'end', b: 'b', bVertex: 'start' }],
    }
    const baseline = { a: [0, 0, 10, 0], b: [10, 0, 10, 10] }
    expect(filletUntrimmedEndpointMoved(doc, mutation, baseline, {
      a: [0, 0, 8, 0],
      b: [10, 2, 10, 10],
    })).toBeNull()
    const moved = filletUntrimmedEndpointMoved(doc, mutation, baseline, {
      a: [0, 0, 8, 0],
      b: [10, 2, 11, 10],
    })
    expect(moved).toContain('untrimmed endpoint b:end')
  })

  it('checks arc and spline endpoints as well as lines', () => {
    const doc = makeDoc(makeSketch('sk', {
      entities: [
        { id: 'arc1', kind: 'arc' },
        { id: 'sp1', kind: 'spline' },
      ],
      initial: {
        arc1: [10, 0, 5, 0, 90],
        sp1: [0, 0, 1, 1, 2, 1, 3, 0],
      },
      constraints: [],
    }))
    const mutation: Extract<Mutation, { type: 'fillet_corners' }> = {
      type: 'fillet_corners',
      featureId: 'sk',
      radius: 2,
      corners: [{ a: 'a', aVertex: 'end', b: 'b', bVertex: 'start' }],
    }
    const baseline = {
      arc1: [10, 0, 5, 0, 90],
      sp1: [0, 0, 1, 1, 2, 1, 3, 0],
    }
    expect(filletUntrimmedEndpointMoved(doc, mutation, baseline, baseline)).toBeNull()
    expect(filletUntrimmedEndpointMoved(doc, mutation, baseline, {
      ...baseline,
      arc1: [10, 0, 5, 0, 80],
    })).toContain('untrimmed endpoint arc1:end')
    expect(filletUntrimmedEndpointMoved(doc, mutation, baseline, {
      ...baseline,
      sp1: [0, 0, 1, 1, 2, 1, 4, 0],
    })).toContain('untrimmed endpoint sp1:end')
  })
})

describe('the fuzz failure document', () => {
  it('captures the failing step as a document the app loader accepts', async () => {
    const seed = rollbackFaultSeed()
    const result = await runFake(seed, ROLLBACK_FAULT_STEPS, { presyncRollback: false })
    expect(result.violations.length).toBeGreaterThan(0)
    expect(result.failureDocs.length).toBeGreaterThan(0)
    const loaded = loadPartDocText(stringify(result.failureDocs[0].doc))
    expect(loaded.ok, loaded.ok ? '' : `${loaded.error.field}: ${loaded.error.message}`).toBe(true)
  })
})

describe('the fuzz minimiser', () => {
  it('finds a seed whose sequence draws the rollback fault', () => {
    expect(rollbackFaultSeed()).toBeGreaterThanOrEqual(0)
  })

  it('reduces the failing seed to the one step that faults', async () => {
    const steps = generateSequence(rollbackFaultSeed(), ROLLBACK_FAULT_STEPS)
    const fails = async (candidate: readonly FuzzStep[]): Promise<boolean> => {
      const result = await runFuzzSequence(candidate, fakeSolver(), { presyncRollback: false })
      return result.violations.length > 0
    }
    expect(await fails(steps)).toBe(true)

    const minimal = await minimizeSequence(steps, fails)

    expect(minimal).toEqual([{ kind: 'mutation', type: 'set_rollback' }])
  })

  it('keeps the order and both steps when the failure needs an undo then a redo', async () => {
    const steps: FuzzStep[] = [
      { kind: 'undo' },
      { kind: 'mutation', type: 'add_sketch' },
      { kind: 'redo' },
    ]
    const fails = (candidate: readonly FuzzStep[]): boolean =>
      candidate.some(step => step.kind === 'undo') && candidate.some(step => step.kind === 'redo')

    expect(await minimizeSequence(steps, fails)).toEqual([{ kind: 'undo' }, { kind: 'redo' }])
  })

  it('returns the sequence unchanged when it does not fail', async () => {
    const steps: FuzzStep[] = [{ kind: 'undo' }, { kind: 'redo' }]
    expect(await minimizeSequence(steps, () => false)).toEqual(steps)
  })
})
