// @vitest-environment node
//
// The algorithm rule's other half: an exact HLR run that throws an ordinary
// (non-trap) error falls back to polygonal, and the view carries the
// `hidden-approximated` note. The circular array is the corpus case where the
// exact path throws a C++ exception; a silent fallback is forbidden.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { projectViews } from '../projectViews'
import { decodeDvp } from '../dvpCodec'
import { FOUR_VIEWS, installProjectionKernel, oc, solveBytes } from './projectTestUtils'

const CORPUS = fileURLToPath(new URL('../../../wasm-kernel/regression-baseline.json', import.meta.url))

describeReal('exact falls back to poly, with a note (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  it('names the fallback and still emits every view', async () => {
    const entries = JSON.parse(readFileSync(CORPUS, 'utf8')) as { label: string; spec: Record<string, unknown> }[]
    const spec = entries.find((entry) => entry.label === 'circular_array_3copies')?.spec
    expect(spec, 'the corpus keeps the circular array case').toBeDefined()

    const result = await projectViews(spec!, undefined, FOUR_VIEWS, [], 1)
    expect(result).not.toBeNull()
    expect(result!.notes).toHaveLength(FOUR_VIEWS.length)
    for (const [index, note] of result!.notes.entries()) {
      expect(note.code).toBe('hidden-approximated')
      expect(note.frame).toBe(index)
      expect(note.message).toMatch(/polygonal/)
    }
    for (const bytes of result!.projections) {
      expect(bytes).toBeInstanceOf(Uint8Array)
      expect(decodeDvp(bytes!).segments.length).toBeGreaterThan(0)
    }
  }, 600_000)
})
