// @vitest-environment node
//
// Phase 0 of `doc-core-part`: measure the whole-document JSON crossing and the
// history clone on both sides of the `doc-wasm` boundary, so the boundary
// decision is made by numbers. It is opt-in because a timing assertion on a
// shared runner is noise; the gate skips it and loads neither wasm nor a
// corpus file.
//
//   cd frontend && DOC_BENCH=1 npx vitest run src/wasm-kernel/__tests__/docCrossingBench.test.ts
//
// The measured documents are every case in `corpus-manifest.json` (through the
// real spec frozen in `regression-baseline.json`) plus every real document in
// `frontend/regressions`, sorted by JSON size. The largest is the decision
// input: under 2 ms means the part session crosses whole snapshots per version.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { listRegressionCases } from '@/regressions/corpus'
import { partSpecFromText } from '@/utils/partExport'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import {
  DEFAULT_ROUNDS,
  formatMeasurement,
  measureDocCrossing,
  type CrossingMeasurement,
} from '@/wasm-kernel/docCrossingMeasure'

const enabled = process.env.DOC_BENCH === '1'
const describeBench = enabled ? describe : describe.skip
const HERE = dirname(fileURLToPath(import.meta.url))
const WASM_KERNEL = resolve(HERE, '..')

interface BenchDoc {
  label: string
  doc: unknown
}

interface BaselineEntry {
  label: string
  spec?: unknown
}

function manifestDocs(): BenchDoc[] {
  const manifest = JSON.parse(
    readFileSync(resolve(WASM_KERNEL, 'corpus-manifest.json'), 'utf8'),
  ) as { cases: Record<string, unknown> }
  const baseline = JSON.parse(
    readFileSync(resolve(WASM_KERNEL, 'regression-baseline.json'), 'utf8'),
  ) as BaselineEntry[]
  const byLabel = new Map(baseline.map(entry => [entry.label, entry]))
  const docs: BenchDoc[] = []
  for (const label of Object.keys(manifest.cases)) {
    const entry = byLabel.get(label)
    if (entry === undefined) {
      throw new Error(`corpus-manifest.json names ${label}, but regression-baseline.json has no entry`)
    }
    if (entry.spec === null || typeof entry.spec !== 'object') {
      throw new Error(`${label}: the baseline entry has no document spec to measure`)
    }
    docs.push({ label: `corpus/${label}`, doc: entry.spec })
  }
  return docs
}

function realDocs(): BenchDoc[] {
  return listRegressionCases().map(regressionCase => ({
    label: `regressions/${regressionCase.name}`,
    doc: partSpecFromText(regressionCase.recipe),
  }))
}

function documentBytes(doc: BenchDoc): number {
  return new TextEncoder().encode(JSON.stringify(doc.doc)).byteLength
}

const wasm = enabled ? loadDocWasmNode() : null

describeBench('doc crossing bench', () => {
  it('has the document package and the phase-0 scaffold', () => {
    expect(wasm, 'DOC_BENCH=1 but doc-wasm pkg-node is absent; run `just wasm`').toBeTruthy()
    expect(wasm!.json_roundtrip, 'doc-wasm has no json_roundtrip; run `just wasm`').toBeTruthy()
    expect(wasm!.JsonSnapshot, 'doc-wasm has no JsonSnapshot; run `just wasm`').toBeTruthy()
  })

  it('loads every corpus document as JSON text', () => {
    const docs = enabled ? [...manifestDocs(), ...realDocs()] : []
    expect(docs.length).toBeGreaterThan(0)
    for (const doc of docs) {
      const text = JSON.stringify(doc.doc)
      expect(typeof text, `${doc.label} does not serialise`).toBe('string')
      expect(() => JSON.parse(text), `${doc.label} no longer parses`).not.toThrow()
      expect(documentBytes(doc), `${doc.label} is empty`).toBeGreaterThan(0)
    }
  })

  it('measures the largest documents and reports the decision input', () => {
    const docs = [...manifestDocs(), ...realDocs()]
      .map(doc => ({ ...doc, bytes: documentBytes(doc) }))
      .sort((a, b) => b.bytes - a.bytes)
    expect(docs.length).toBeGreaterThan(0)

    const measurements: CrossingMeasurement[] = []
    for (const doc of docs) {
      measurements.push(measureDocCrossing(doc.label, doc.doc, wasm!, DEFAULT_ROUNDS))
    }
    // Every document is measured so a broken one fails by name, but the table
    // prints the largest few only: those are the decision input.
    for (const measurement of measurements.slice(0, 10)) {
      console.log(formatMeasurement(measurement))
    }
    const largestManifest = measurements.find(measurement => measurement.label.startsWith('corpus/'))
    if (largestManifest !== undefined) {
      console.log(
        `[doc-bench] manifest_largest=${largestManifest.label} bytes=${largestManifest.bytes} `
        + `rust_roundtrip_median=${largestManifest.rustRoundtrip.medianMs.toFixed(3)}ms`,
      )
    }
    const largest = measurements[0]
    console.log(
      `[doc-bench] largest=${largest.label} bytes=${largest.bytes} `
      + `rust_roundtrip_median=${largest.rustRoundtrip.medianMs.toFixed(3)}ms `
      + `decision=${largest.rustRoundtrip.medianMs < 2 ? 'whole-snapshot' : 'per-feature-revisions'}`
      + ` (rule: under 2ms -> whole snapshots per version)`,
    )
    expect(largest.bytes).toBeGreaterThan(0)
  }, 120_000)
})
