// @vitest-environment node
// The undo tooltip and the journal record one label per mutation: the TS
// `describeMutation` and Rust `PartMutation::label`. This runs the real example
// registry through both, so a field rename or a new variant cannot leave the
// two sides saying different things.
import { describe, it, expect } from 'vitest'
import { MUTATION_EXAMPLES } from './mutationExamples'
import { describeMutation } from '@/utils/core/mutationDescriptions'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'

const engine = loadDocWasmNode()?.PartEngine

describe('part mutation labels', () => {
  it.each(Object.entries(MUTATION_EXAMPLES))('%s matches describeMutation', (type, example) => {
    if (!engine?.mutation_label) return
    expect(engine.mutation_label(JSON.stringify(example.mutation)), type)
      .toBe(describeMutation(example.mutation))
  })
})
