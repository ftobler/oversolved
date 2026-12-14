// @vitest-environment node
//
// bugreports/20261213_1722_revolve_fails_while_succeeding.md: the report's
// quarter-cylinder revolve fuses into part 1 (two solids that only touch) and
// the fuse loses 1.48 mm3 of material, yet the feature builds ok. The boolean
// soundness gate's old bounds admitted it (a fuse only had to be at least its
// largest operand). With inclusion and exclusion the loss is a refusal, and
// the user sees the sentence with the part's name, never the body id.
//
// The same document's union-boolean variant goes through the same gate: one
// path, one result. The profile stays `new` at 21.1019 and part 1 at 41.1907;
// those are the evidence rows in the plan and must not move.
//
// Phase 0 measured the retry variants (the shapesIntersect settle, a fuse
// without the face merge, and a raw fuse without the clean): every one returns
// the same 60.8127, and this OCC binding does not expose SetFuzzyValue, so the
// gate's refusal is the answer, not a recovery.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { volumeOf } from '../../occ/booleans'
import { DisposeScope } from '../../occ/disposeScope'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import type { BuildResponse } from '../../builder'
import type { OccShape } from '../../occ/occTypes'
import type { PartSolid } from '../../types3d'
import fixture from './fixtures/revolve_fuse_loss.json'

const oc = await loadOcc()
const solveBytes = loadSolver()

type Dict = Record<string, unknown>

const REVOLVE = 'KHkeUPuFJXmUr2p0MdjBdSs8'
const BEFORE_REVOLVE = 'GcZXsf7ReRQXx5IECkfaBQks'
const PART = 'body_ex1'

const REFUSAL = 'revolve: part 1: the result is not a valid solid; the build was refused'

function clone(): Dict {
  return JSON.parse(JSON.stringify(fixture)) as Dict
}

/** The report's document with the last revolve set to its `new` variant. */
function newVariant(): Dict {
  const doc = clone()
  const last = (doc.features as Dict[]).find((f) => f.id === REVOLVE)!
  const revolve = { ...(last.revolve as Dict), operation: 'new' }
  last.revolve = revolve
  return doc
}

function volumeOfPart(
  h: SharedHarness,
  response: BuildResponse,
  checkpointId: string,
  partId: string,
): number {
  const checkpoint = response._build_state!.checkpoints[checkpointId]
  const part = checkpoint.body_store_snapshot[partId] as PartSolid
  const scope = new DisposeScope()
  try {
    return volumeOf(oc!, scope, h.table.get<OccShape>(part.shape!))
  } finally {
    scope.dispose()
  }
}

describe.skipIf(!oc || !solveBytes)('the report fuse that loses material (real OCC)', () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    if (solveBytes) { resetSketchSolver(); setSketchSolver(solveBytes) }
  })

  it('refuses the add and leaves part 1 unchanged', { timeout: 120_000 }, () => {
    const result = h.run(clone())
    expect(result.result[REVOLVE]).toMatchObject({ status: 'exception', exception: REFUSAL })
    expect(volumeOfPart(h, result, REVOLVE, PART)).toBeCloseTo(41.190675, 4)
  })

  it('keeps the earlier revolve ok at its own volume', { timeout: 120_000 }, () => {
    const result = h.run(clone())
    expect(result.result[BEFORE_REVOLVE]).toMatchObject({ status: 'ok' })
    expect(volumeOfPart(h, result, BEFORE_REVOLVE, PART)).toBeCloseTo(41.190675, 4)
  })

  it('builds the new variant as its own part and leaves part 1 alone', { timeout: 120_000 }, () => {
    const result = h.run(newVariant())
    expect(result.result[REVOLVE]).toMatchObject({ status: 'ok' })
    expect(volumeOfPart(h, result, REVOLVE, PART)).toBeCloseTo(41.190675, 4)
    expect(volumeOfPart(h, result, REVOLVE, 'body_' + REVOLVE)).toBeCloseTo(21.10193, 4)
  })

  it('refuses the union boolean variant the same way', { timeout: 120_000 }, () => {
    const doc = newVariant()
    ;(doc.features as Dict[]).push({
      id: 'bo_u',
      kind: 'boolean',
      boolean: { operation: 'union', target: '@' + PART, tools: ['@body_' + REVOLVE] },
    })
    const result = h.run(doc)
    expect(result.result.bo_u).toMatchObject({
      status: 'exception',
      exception: 'boolean: part 1: the result is not a valid solid; the build was refused',
    })
  })
})
