// @vitest-environment node
//
// The compound draw tools must author a constraint set the solver reads as
// independent: a freshly drawn shape that already carries a flagged
// (superfluous) constraint shows up as "broken" the moment it lands. The
// center rectangle used to write a midpoint on BOTH diagonals; the rectangle
// is a parallelogram, whose diagonals bisect each other, so the second one
// was redundant and flagged (bugreports/20261107_1255_center_rectangle.md).
//
// Runs against the real node wasm; skips when the gitignored pkg-node build is
// absent (run `just wasm`).

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { solveSketch, setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { initGlobalRepo } from '../../query'
import { emptyDriveDoc } from '@/drive/headlessOps'
import { applyAddSketch } from '@/utils/yamlMutations/featureAdmin'
import { applyAddConstraint, applyAddRect, applyAddCenterRect, applyAddNgon, applyAddOffset } from '@/utils/yamlMutations/sketch'
import { featureById } from '@/testing/featureAccess'
import type { PartDoc } from '@/types/cad'

const solveBytes = loadSolver()

function sketchDoc(author: (doc: PartDoc) => void): PartDoc {
  const doc = emptyDriveDoc()
  applyAddSketch(doc, 'sk1', 'sketch 1', '@builtin_plane_top')
  author(doc)
  return doc
}

function solveSk1(doc: PartDoc) {
  const feature = featureById(doc, 'sk1', 'sketch')
  return solveSketch(feature as unknown as Record<string, unknown>, initGlobalRepo(), {})
}

const flagged = (out: ReturnType<typeof solveSk1>): string[] =>
  Object.entries(out.constraints ?? {})
    .filter(([, c]) => c.superfluous || c.culprit)
    .map(([id]) => id)

describe.skipIf(!solveBytes)('compound draw tools author no redundant constraint', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
  })
  afterAll(() => resetSketchSolver())

  it('a center rectangle pinned to the origin flags nothing', () => {
    // The report's exact gesture: center snapped onto the origin.
    const doc = sketchDoc((d) => applyAddCenterRect(d, 'sk1', [0, 0], [14.93, 24.66], '@builtin_origin'))
    const out = solveSk1(doc)
    expect(flagged(out)).toEqual([])
    expect(out.status).not.toBe('overconstrained')
  })

  it('a free center rectangle flags nothing and authors one diagonal midpoint', () => {
    const doc = sketchDoc((d) => applyAddCenterRect(d, 'sk1', [3, -2], [8, 5]))
    expect(flagged(solveSk1(doc))).toEqual([])
    const sk = featureById(doc, 'sk1', 'sketch')
    expect((sk.constraints ?? []).filter((c) => c.kind === 'midpoint')).toHaveLength(1)
  })

  it('a corner rectangle flags nothing', () => {
    const doc = sketchDoc((d) => applyAddRect(d, 'sk1', [0, 0], [10, 6], '@builtin_origin'))
    expect(flagged(solveSk1(doc))).toEqual([])
  })

  // The offset tool authors one `parallel` per line; the user then dimensions
  // the gap. That distance holds the direction as well, which must not make
  // either row superfluous.
  it('an offset rectangle flags nothing, dimensioned or not', () => {
    const doc = sketchDoc((d) => {
      applyAddRect(d, 'sk1', [0, 0], [10, 6], '@builtin_origin')
      const sources = featureById(d, 'sk1', 'sketch').entities!.map((e) => e.id)
      applyAddOffset(d, 'sk1', sources, 2)
    })
    const bare = solveSk1(doc)
    expect(flagged(bare)).toEqual([])

    const parallels = featureById(doc, 'sk1', 'sketch').constraints!.filter((c) => c.kind === 'parallel')
    expect(parallels).toHaveLength(4)
    for (const { a, b } of parallels) {
      const operands = [a, b].map((ref) => `entity:sk1:${String(ref).slice(1)}`)
      expect(applyAddConstraint(doc, 'sk1', 'line_distance', operands, 2, undefined, -1)).not.toBe(false)
    }
    const dimensioned = solveSk1(doc)
    expect(featureById(doc, 'sk1', 'sketch').constraints!.filter((c) => c.kind === 'line_distance')).toHaveLength(4)
    expect(flagged(dimensioned)).toEqual([])
    expect(dimensioned.dof).toBe(bare.dof! - 4)
    expect(dimensioned.status).toBe(bare.status)
  })

  it('an n-gon flags nothing', () => {
    const doc = sketchDoc((d) => applyAddNgon(d, 'sk1', [0, 0], [5, 0], 6, null, '@builtin_origin'))
    expect(flagged(solveSk1(doc))).toEqual([])
  })
})
