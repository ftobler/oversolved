// @vitest-environment node
//
// bugreports/20261213_1722_revolve_fails_while_succeeding.md: the report's
// quarter-cylinder revolve fused into part 1 and lost 1.48 mm3. The loss was
// the revolve's own degenerate analytic torus face (near-tangent fillet arc,
// see revolveHornTorusReal.test.ts), not the face-on-face touch: with the
// axis snapped to exact arc tangency both parts build sound and the fuse keeps
// their exact material sum. The boolean soundness gate still refuses any
// genuine loss; the revolve's Pappus guard refuses a bad tool before the
// boolean can blame the touch.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { volumeOf } from '../../occ/booleans'
import { DisposeScope } from '../../occ/disposeScope'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadPartDoc } from '@/persistence/docSchema'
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
const PART2 = 'body_' + REVOLVE

const PART1_VOLUME = 41.1906765
// Pappus volume of the report profile: a 3 x 3 square with the corner on the
// axis filleted r 0.5, swept 90 degrees. The fillet arc tangency is exact after
// the revolve axis snap; the additive part 2 volume moved from the broken
// 21.10193 to this exact law.
const HORN_VOLUME = (Math.PI / 2) * (13.5 - 5 / 48 + Math.PI / 32)

function clone(): Dict {
  // The fixture is a version-9 report document: open it through the loader so
  // its face sketches get the legacy frame stamp they were authored under.
  const loaded = loadPartDoc(JSON.parse(JSON.stringify(fixture)))
  if (!loaded.ok) throw new Error(`fixture refused: ${loaded.error.field} ${loaded.error.message}`)
  return loaded.doc as Dict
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

describe.skipIf(!oc || !solveBytes)('the report fuse that lost material (real OCC)', () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    if (solveBytes) { resetSketchSolver(); setSketchSolver(solveBytes) }
  })

  it('builds the add and fuses part 2 into part 1 at the exact sum', { timeout: 120_000 }, () => {
    const result = h.run(clone())
    expect(result.result[REVOLVE]).toMatchObject({ status: 'ok' })
    expect(volumeOfPart(h, result, REVOLVE, PART)).toBeCloseTo(PART1_VOLUME + HORN_VOLUME, 4)
  })

  it('keeps the earlier revolve ok at its own volume', { timeout: 120_000 }, () => {
    const result = h.run(clone())
    expect(result.result[BEFORE_REVOLVE]).toMatchObject({ status: 'ok' })
    expect(volumeOfPart(h, result, BEFORE_REVOLVE, PART)).toBeCloseTo(PART1_VOLUME, 4)
  })

  it('builds the new variant as its own part and leaves part 1 alone', { timeout: 120_000 }, () => {
    const result = h.run(newVariant())
    expect(result.result[REVOLVE]).toMatchObject({ status: 'ok' })
    expect(volumeOfPart(h, result, REVOLVE, PART)).toBeCloseTo(PART1_VOLUME, 4)
    expect(volumeOfPart(h, result, REVOLVE, PART2)).toBeCloseTo(HORN_VOLUME, 4)
  })

  it('unions the new variant into part 1 at the exact sum, as one part', { timeout: 120_000 }, () => {
    const doc = newVariant()
    ;(doc.features as Dict[]).push({
      id: 'bo_u',
      kind: 'boolean',
      boolean: { operation: 'union', target: '@' + PART, tools: ['@' + PART2] },
    })
    const result = h.run(doc)
    expect(result.result.bo_u).toMatchObject({ status: 'ok' })
    const store = result._build_state!.checkpoints.bo_u.body_store_snapshot as Record<string, PartSolid>
    expect(Object.keys(store)).toEqual([PART])
    expect(volumeOfPart(h, result, 'bo_u', PART)).toBeCloseTo(PART1_VOLUME + HORN_VOLUME, 4)
  })
})
