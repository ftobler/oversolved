// @vitest-environment node
//
// The Part-subject merge-target family's pinned seeds: chains whose tail splits
// the body and then fuses one half into the other through `target_body`, the
// same split-tail shape `splitChainReal.test.ts` pins. A generator or runner
// change that stops reaching the kind, or that turns one of these into a refusal
// or a store violation, fails here by seed instead of hiding in the sweep's
// aggregate.
//
// Skips when OCC.js is absent, like every *Real suite.

import { describe, it, expect } from 'vitest'
import { loadOcc } from '@/kernel/occ/loadOcc'
import { generateRecipe } from '@/testing/robustnessFuzz/recipe'
import { runChain } from '@/testing/robustnessFuzz/chain'

const oc = await loadOcc()

// Seeds where the split produces a second part and the array fuses into it.
// Seeds whose chain reaches the tail and fuses into the split sibling; the
// others stop earlier on a drawn step's own refusal.
const PINNED: readonly number[] = [3, 5, 6, 8, 9, 10, 14, 16, 18, 19, 20, 21, 22]

describe.skipIf(!oc)('merge-target tail pinned seeds (real OCC)', () => {
  for (const seed of PINNED) {
    it(`seed ${seed} fuses the array into the split sibling`, () => {
      const recipe = generateRecipe(seed, { patternMergeTargetTail: true })
      const array = recipe.steps.at(-1)
      expect(array?.kind).toBe('linear-array')
      if (array?.kind !== 'linear-array') return
      expect(array.mergeTargetFromSplit).toBe(true)

      const run = runChain(oc!, recipe)
      expect(run.violations).toEqual([])
      const last = run.reports.at(-1)
      expect(last?.kind).toBe('linear-array')
      expect(last?.status, last?.error).toBe('built')
    }, 240_000)
  }
})
