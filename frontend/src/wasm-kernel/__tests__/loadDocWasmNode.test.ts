// A present Node package that predates the part engine must be named as a stale
// build, not reported as "the document package is not loaded".
import { describe, it, expect } from 'vitest'
import { requirePartEngine } from '../loadDocWasmNode'

describe('requirePartEngine', () => {
  it('names a package without PartEngine as a stale build', () => {
    expect(() => requirePartEngine(null)).toThrow(/PartEngine.*just wasm/)
  })

  it('keeps a present PartEngine', () => {
    const engine = { open: () => undefined } as never
    expect(requirePartEngine(engine)).toBe(engine)
  })
})
