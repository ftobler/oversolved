// @vitest-environment node
//
// The browser probe's corpus loader, run through Vitest's Vite pipeline: the
// same `?raw` manifest/baseline imports and the same `import.meta.glob` over
// `frontend/regressions` that the dev-server probe uses. This catches a broken
// glob or raw-import path without opening a browser; the measurement itself is
// the node crossing bench's job.
import { describe, expect, it } from 'vitest'

import { loadBenchDocs } from '@/components/Viewport/docCrossingProbe'

const enabled = process.env.DOC_BENCH === '1'
const describeBench = enabled ? describe : describe.skip

describeBench('browser crossing probe data', () => {
  it('loads the manifest cases and the real regression documents', async () => {
    const docs = await loadBenchDocs()
    expect(docs.length).toBeGreaterThan(30)
    expect(docs.some(doc => doc.label === 'corpus/boolean_intersect')).toBe(true)
    expect(docs.some(doc => doc.label.startsWith('regressions/'))).toBe(true)
    for (const doc of docs) {
      expect(typeof JSON.stringify(doc.doc), `${doc.label} does not serialise`).toBe('string')
    }
  }, 30_000)
})
