// @vitest-environment node
//
// HLR_BENCH=1 only (skipped in the gate). Sweeps the regression corpus, four
// named views per document, exact and polygonal, and prints median / p95 HLR
// milliseconds per view, the face count it covered, and any failure (trap,
// exception, empty output). The table lives in the knowledge base and sets the
// algorithm rule in `projectViews.ts`.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DisposeScope, withTransientScope } from '../../occ/disposeScope'
import { setSketchSolver, resetSketchSolver } from '../../features/sketch'
import { SharedHarness } from '../../occ/sharedHarness'
import { canonicalFaces } from '../../occ/partNames'
import { projectShapes } from '../../occ/hlr'
import type { OccShape } from '../../occ/occTypes'
import { extractOccErrorMessage, isKernelTrap } from '../../errors'
import { FRAMES, installProjectionKernel, oc, solveBytes } from './projectTestUtils'

const CORPUS = fileURLToPath(new URL('../../../wasm-kernel/regression-baseline.json', import.meta.url))
const VIEWS = ['front', 'top', 'right', 'iso'] as const
const RUN = process.env.HLR_BENCH === '1'

function percentile(values: number[], p: number): number {
  if (values.length === 0) return Number.NaN
  const sorted = [...values].sort((a, b) => a - b)
  const at = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[at]
}

describeReal('HLR bench (HLR_BENCH=1)', { deps: { oc, solver: solveBytes }, enabled: RUN }, () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
    installProjectionKernel()
  })

  it('sweeps the regression corpus in four views, exact and poly', () => {
    const entries = JSON.parse(readFileSync(CORPUS, 'utf8')) as { label: string; ok: boolean; spec: Record<string, unknown> }[]
    const rows: Record<string, number[]> = {}
    let faces = 0
    let documents = 0
    const failures: string[] = []

    for (const entry of entries) {
      if (!entry.ok) continue
      let response
      try {
        response = h.run(entry.spec)
      } catch (e) {
        failures.push(`${entry.label}: build ${isKernelTrap(e) ? 'trap' : 'exception'}`)
        continue
      }
      const state = response._build_state
      const last = state.feature_order[state.feature_order.length - 1]
      const store = (state.checkpoints[last]?.body_store_snapshot ?? {}) as Record<string, { shape: unknown }>
      const solids: OccShape[] = []
      for (const body of Object.values(store)) {
        if (body.shape == null) continue
        solids.push(h.table.get<OccShape>(body.shape as never))
      }
      if (solids.length === 0) continue
      documents++
      const scope = new DisposeScope()
      try {
        for (const solid of solids) faces += canonicalFaces(oc!, scope, solid).length
      } finally {
        scope.dispose()
      }

      for (const view of VIEWS) {
        for (const algo of ['exact', 'poly'] as const) {
          try {
            const raw = withTransientScope((scope) => projectShapes(oc!, scope, solids, FRAMES[view], {
              algo, hidden: true, smooth: true, sewn: true, outline: true,
            }))
            if (raw.segClass.length === 0) failures.push(`${entry.label}/${view}/${algo}: empty output`)
            const key = `${view}/${algo}`
            rows[key] ??= []
            rows[key].push(raw.ms)
          } catch (e) {
            const detail = extractOccErrorMessage(oc, e)
            failures.push(`${entry.label}/${view}/${algo}: ${isKernelTrap(e) ? 'trap' : 'exception'} (${detail.slice(0, 120)})`)
          }
        }
      }
    }

    const table = Object.entries(rows).map(([key, values]) => ({
      view: key,
      n: values.length,
      median: Number(percentile(values, 50).toFixed(2)),
      p95: Number(percentile(values, 95).toFixed(2)),
    }))
    console.log(`\nHLR bench: ${documents} documents, ${faces} faces, ${failures.length} failures`)
    console.table(table)
    for (const failure of failures) console.log('  failure:', failure)
    expect(documents).toBeGreaterThan(0)
  }, 1_800_000)
})
