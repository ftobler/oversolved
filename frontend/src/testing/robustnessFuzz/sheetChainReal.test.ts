// @vitest-environment node
//
// The sheet tail's pinned seeds: Convert, a checked through cut that builds, and
// an add the policy refuses with the store restored. A generator or runner
// change that stops reaching the path, that turns the cut into a refusal, or
// that lets the refused add leave the store modified fails here by seed.

import { describe, it, expect } from 'vitest'
import { loadOcc } from '@/kernel/occ/loadOcc'
import { generateRecipe } from '@/testing/robustnessFuzz/recipe'
import { runChain } from '@/testing/robustnessFuzz/chain'

const oc = await loadOcc()

const PINNED: readonly number[] = [5, 35]

describe.skipIf(!oc)('sheet-tail pinned seeds (real OCC)', () => {
  for (const seed of PINNED) {
    it(`seed ${seed} converts, cuts and refuses the add`, () => {
      const recipe = generateRecipe(seed, { sheetTail: true })
      expect(recipe.steps.slice(-3).map((step) => step.kind)).toEqual(['sheet-start', 'sheet-cut', 'sheet-add'])
      const run = runChain(oc!, recipe)
      expect(run.violations).toEqual([])
      const [start, cut, add] = run.reports.slice(-3)
      expect(start.kind).toBe('sheet-start')
      expect(start.status, start.error).toBe('built')
      expect(cut.status, cut.error).toBe('built')
      expect(add.status, add.error).toBe('refused')
      expect(add.error).toContain('not a sheet operation')
    }, 240_000)
  }
})
