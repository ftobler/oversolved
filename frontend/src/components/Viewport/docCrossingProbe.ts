// A dev-only console probe for the phase-0 document boundary measurement. The
// hook in `useDocCrossingProbe` loads this module only while the transient
// debug flag is armed, so neither the gate nor a normal app load parses the
// corpus or fetches doc-wasm.
//
// The corpus is the real checked-in documents: the manifest cases through the
// frozen baseline, plus `frontend/regressions`.

import { partSpecFromText } from '@/utils/partExport'
import { loadDocWasm } from '@/wasm-kernel/docWasm'
import {
  DEFAULT_ROUNDS,
  formatMeasurement,
  measureDocCrossing,
  type CrossingMeasurement,
} from '@/wasm-kernel/docCrossingMeasure'

const BROWSER_DOCS = 5

interface BenchDoc {
  label: string
  doc: unknown
}

interface BaselineEntry {
  label: string
  spec?: unknown
}

/** Load the real corpus through Vite's raw imports; exported for the bench test. */
export async function loadBenchDocs(): Promise<BenchDoc[]> {
  const [manifestModule, baselineModule] = await Promise.all([
    import('@/wasm-kernel/corpus-manifest.json?raw'),
    import('@/wasm-kernel/regression-baseline.json?raw'),
  ])
  const manifest = JSON.parse(manifestModule.default) as { cases: Record<string, unknown> }
  const baseline = JSON.parse(baselineModule.default) as BaselineEntry[]
  const byLabel = new Map(baseline.map(entry => [entry.label, entry]))

  const docs: BenchDoc[] = []
  for (const label of Object.keys(manifest.cases)) {
    const entry = byLabel.get(label)
    if (entry === undefined) {
      throw new Error(`corpus-manifest.json names ${label}, but the baseline has no entry`)
    }
    if (entry.spec === null || typeof entry.spec !== 'object') {
      throw new Error(`${label}: the baseline entry has no document spec to measure`)
    }
    docs.push({ label: `corpus/${label}`, doc: entry.spec })
  }

  // The real documents are YAML, so they load as raw text through the one
  // loader, exactly as the app reads them.
  const recipes = import.meta.glob<string>('../../../regressions/*/recipe.yaml', {
    query: '?raw',
    import: 'default',
  })
  for (const [path, load] of Object.entries(recipes)) {
    const name = path.split('/').at(-2) ?? path
    docs.push({ label: `regressions/${name}`, doc: partSpecFromText(await load()) })
  }
  return docs
}

function sortedByBytes(docs: BenchDoc[]): Array<BenchDoc & { bytes: number }> {
  return docs
    .map(doc => ({
      ...doc,
      bytes: new TextEncoder().encode(JSON.stringify(doc.doc)).byteLength,
    }))
    .sort((a, b) => b.bytes - a.bytes)
}

/** Run the browser half of the crossing bench and log the table. */
export async function runDocCrossingProbe(rounds = DEFAULT_ROUNDS): Promise<CrossingMeasurement[]> {
  const api = await loadDocWasm()
  if (api === null) {
    throw new Error('doc-wasm could not load; run `just wasm` and reload the dev server')
  }
  const docs = sortedByBytes(await loadBenchDocs())
  if (docs.length === 0) throw new Error('the corpus is empty')

  // The largest few, plus the largest manifest case: the manifest documents are
  // all smaller than the real ones, so the top slice alone would hide them.
  const selected = docs.slice(0, BROWSER_DOCS)
  const manifestLargest = docs.find(doc => doc.label.startsWith('corpus/'))
  if (manifestLargest !== undefined && !selected.includes(manifestLargest)) {
    selected.push(manifestLargest)
  }

  const results: CrossingMeasurement[] = []
  for (const doc of selected) {
    results.push(measureDocCrossing(doc.label, doc.doc, api, rounds))
  }
  for (const result of results) console.log(formatMeasurement(result))
  const largestManifest = results.find(result => result.label.startsWith('corpus/'))
  if (largestManifest !== undefined) {
    console.log(
      `[doc-bench] manifest_largest=${largestManifest.label} bytes=${largestManifest.bytes} `
      + `rust_roundtrip_median=${largestManifest.rustRoundtrip.medianMs.toFixed(3)}ms`,
    )
  }
  const largest = results[0]
  console.log(
    `[doc-bench] largest=${largest.label} bytes=${largest.bytes} `
    + `rust_roundtrip_median=${largest.rustRoundtrip.medianMs.toFixed(3)}ms `
    + `decision=${largest.rustRoundtrip.medianMs < 2 ? 'whole-snapshot' : 'per-feature-revisions'}`,
  )
  return results
}
