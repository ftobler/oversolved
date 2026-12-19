// @vitest-environment node
//
// Call-count ratchet for one hole's build cost, on the corpus document's
// five-site through counterbore (regressions/counterbore-hole-five-sites).
// Timing is turned on only for the hole's own incremental solve (the prefix
// without the hole is built first), so every counted phase belongs to the hole
// and the numbers cannot drift with machine speed.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { loadOcc } from '../../occ/loadOcc'
import { solveLocally, setSolveLocalsForTest } from '../../solveLocally'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { startPhaseTiming, stopPhaseTiming } from '../../occ/phaseTimer'
import { partExportSpec, partSpecFromText } from '@/utils/partExport'
import { yieldToEventLoop } from '@/testing/yieldToEventLoop'

const oc = await loadOcc()
const solveBytes = loadSolver()

const HOLE_ID = '8ydcnV9orlQx9yqSAYjpv0lf'
const DOC_ID = 'hole-build-cost'

function recipe(): string {
  return readFileSync(
    new URL('../../../../regressions/counterbore-hole-five-sites/recipe.yaml', import.meta.url),
    'utf8',
  )
}

describe.skipIf(!oc || !solveBytes)('one hole\'s build cost (real OCC + Rust solver)', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes)
    setSolveLocalsForTest(async () => oc)
  })

  afterAll(() => {
    setSolveLocalsForTest(null)
    resetSketchSolver()
  })

  it('pins the hole\'s boolean, probe, cutter and adaptive-read call counts', async () => {
    const loaded = partExportSpec(partSpecFromText(recipe()))
    const features = loaded.features as Array<Record<string, unknown>>
    const holeAt = features.findIndex((feature) => feature.id === HOLE_ID)
    expect(holeAt).toBeGreaterThan(0)
    const withoutHole = { ...loaded, id: DOC_ID, features: features.slice(0, holeAt) }
    const withHole = { ...loaded, id: DOC_ID, features: features.slice(0, holeAt + 1) }

    const prefix = await solveLocally(withoutHole, { bypassCache: true })
    expect(prefix).not.toBeNull()
    await yieldToEventLoop()

    startPhaseTiming()
    const built = await solveLocally(withHole, {})
    const phases = stopPhaseTiming()
    expect(built).not.toBeNull()
    expect((built!.result[HOLE_ID] as { status?: string }).status).toBe('ok')
    // The prefix was restored, so every counted phase below belongs to the hole.
    expect(phases.get('build.feature')?.calls).toBe(1)

    const calls = (name: string): number => phases.get(name)?.calls ?? 0
    // Five sites: five cut booleans, five cutter fuses (counterbore step), and
    // one hit probe plus two side-vote probes per site.
    expect(calls('hole.cut')).toBe(5)
    expect(calls('hole.cutter')).toBe(5)
    expect(calls('hole.probe')).toBe(15)
    expect(calls('boolean.run')).toBe(10)
    // Every boolean's soundness gate reads the default rule; these sound
    // results sit near zero margin on the exact-law path, so none re-reads
    // adaptively.
    expect(calls('sound.read.default')).toBe(10)
    expect(calls('sound.read.adaptive')).toBe(0)
    // Per site: the cut gate reuses the hit probe's shared volume, so only the
    // counterbore fuse gate still builds a Common through booleans.ts (the 10
    // side-vote probes build their own bare Common inside hole.intersects,
    // charged to hole.probe).
    expect(calls('boolean.common')).toBe(5)
  }, 120_000)
})
