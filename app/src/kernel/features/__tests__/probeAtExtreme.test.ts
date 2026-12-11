// @vitest-environment node
//
// The authoring probe for a dimension at an arc's extreme: the solve flags the
// row REDUNDANT | AT_EXTREME, so the dimension dialog presets `driven` instead
// of authoring a row that cannot hold the angle. Runs against the real node
// wasm; skips when the gitignored build is absent.
//
// The draft is the report's own x distance re-added to a copy of the sketch that
// already carries it, which is the shape the dialog probes: the rest of the
// sketch is fully constrained, so only the draft's rank verdict can decide.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PartDoc, SketchFeature } from '@/types/cad'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import {
  probeRedundantConstraint,
  probeRedundantConstraintDetail,
  resetSketchSolver,
  setSketchSolver,
} from '../sketch'
import { partSpecFromText } from '@/utils/partExport'

const solveBytes = loadSolver()
const DRAFT = 'c_draft_x_at_extreme'
const X_DIM = 'c_point_distance_x_OJPy7uYJ'

function reportSketch(): SketchFeature {
  const recipe = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../../../../regressions/arc-extreme-x-dimension/recipe.yaml'),
    'utf8',
  )
  const doc = partSpecFromText(recipe) as unknown as PartDoc
  return (doc.features ?? []).find(f => f.id === 'sk1') as unknown as SketchFeature
}

describe.skipIf(solveBytes === null)('probeRedundantConstraint at an arc extreme', () => {
  beforeAll(() => {
    if (solveBytes === null) throw new Error('unreachable: skipIf guards the suite')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })
  afterAll(() => resetSketchSolver())

  it('classifies a re-added x distance as redundant, so the dialog presets driven', () => {
    const feature = structuredClone(reportSketch())
    const original = (feature.constraints ?? []).find(c => c.id === X_DIM)
    expect(original).toBeDefined()
    feature.constraints = (feature.constraints ?? []).filter(c => c.id !== X_DIM)
    feature.constraints.push({ ...original!, id: DRAFT })

    expect(probeRedundantConstraint(feature, DRAFT)).toBe(true)
    expect(probeRedundantConstraintDetail(feature, DRAFT)).toEqual({
      redundant: true,
      satisfied: true,
      conflict: false,
    })
  })

  it('does not classify an ordinary x distance away from the extreme as redundant', () => {
    const feature = structuredClone(reportSketch())
    const original = (feature.constraints ?? []).find(c => c.id === X_DIM)
    feature.constraints = (feature.constraints ?? []).filter(c => c.id !== X_DIM)
    // 1.9 is not the arc's radius: the row holds a genuine tilt and drives.
    feature.constraints.push({ ...original!, id: DRAFT, value: 1.9 })

    expect(probeRedundantConstraint(feature, DRAFT)).toBe(false)
  })
})
