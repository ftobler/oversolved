/**
 * The phase-0 boundary measurement: what one whole-document JSON crossing and
 * one snapshot clone cost on either side of the `doc-wasm` boundary.
 *
 * This module is pure and framework-free so the node bench and the browser
 * probe measure the same work. It is deliberately generic JSON (`Value` in
 * Rust), not the part schema phase 1 will define: the measurement must not
 * presuppose the thing the decision is about.
 */

import type { DocWasm } from './docWasm'

export interface TimingSummary {
  medianMs: number
  p95Ms: number
}

export interface CrossingMeasurement {
  label: string
  bytes: number
  rounds: number
  // `JSON.parse(JSON.stringify(doc))`: the node side of a crossing.
  jsRoundtrip: TimingSummary
  // One `json_roundtrip` call: parse to `serde_json::Value`, serialise back.
  rustRoundtrip: TimingSummary
  // `structuredClone(doc)`, today's history snapshot.
  jsClone: TimingSummary
  // One `JsonSnapshot.clone_value()`: a Rust `Value` deep clone.
  rustClone: TimingSummary
}

export const DEFAULT_ROUNDS = 50
const WARMUP_ROUNDS = 5

/** Median of the samples; an empty sample set is a caller bug. */
export function medianMs(samples: readonly number[]): number {
  if (samples.length === 0) throw new Error('medianMs needs at least one sample')
  const sorted = [...samples].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
}

/** Nearest-rank percentile; `fraction` is in (0, 1]. */
export function percentileMs(samples: readonly number[], fraction: number): number {
  if (samples.length === 0) throw new Error('percentileMs needs at least one sample')
  if (!(fraction > 0 && fraction <= 1)) throw new Error('percentileMs fraction must be in (0, 1]')
  const sorted = [...samples].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)
  return sorted[index]
}

export function summarize(samples: readonly number[]): TimingSummary {
  return { medianMs: medianMs(samples), p95Ms: percentileMs(samples, 0.95) }
}

function timeSamples(run: () => void, rounds: number): number[] {
  // Warm the JIT and the wasm boundary once before recording, so the first
  // compile is not charged to the corpus document under test.
  for (let index = 0; index < WARMUP_ROUNDS; index++) run()
  const samples: number[] = []
  for (let index = 0; index < rounds; index++) {
    const start = performance.now()
    run()
    samples.push(performance.now() - start)
  }
  return samples
}

function requireScaffold(api: DocWasm): {
  roundtrip: (json: string) => string
  snapshotClass: NonNullable<DocWasm['JsonSnapshot']>
} {
  if (api.json_roundtrip === undefined) {
    throw new Error('doc-wasm has no json_roundtrip; run `just wasm` before the bench')
  }
  if (api.JsonSnapshot === undefined) {
    throw new Error('doc-wasm has no JsonSnapshot; run `just wasm` before the bench')
  }
  return { roundtrip: api.json_roundtrip, snapshotClass: api.JsonSnapshot }
}

/**
 * Measure one corpus document. The JSON text is produced exactly as the app
 * would produce it (`JSON.stringify` of the parsed document), and both Rust
 * results are checked against the canonical hash before their timings are
 * accepted: a façade that silently changes the document is a failed bench, not
 * a fast one.
 */
export function measureDocCrossing(
  label: string,
  doc: unknown,
  api: DocWasm,
  rounds = DEFAULT_ROUNDS,
): CrossingMeasurement {
  const { roundtrip, snapshotClass } = requireScaffold(api)
  const text = JSON.stringify(doc)
  if (typeof text !== 'string') {
    throw new Error(`${label}: the document does not serialise to JSON text`)
  }
  // Parse before timing: a corpus document that no longer parses must fail
  // loudly here, naming the case, not look like a slow crossing.
  JSON.parse(text)

  const expectedHash = api.doc_hash_json(text)
  const rustText = roundtrip(text)
  if (api.doc_hash_json(rustText) !== expectedHash) {
    throw new Error(`${label}: the Rust round trip changed the document`)
  }
  JSON.parse(rustText)

  const snapshot = snapshotClass.from_json(text)
  try {
    const jsRoundtrip = summarize(timeSamples(() => {
      JSON.parse(JSON.stringify(doc))
    }, rounds))
    const rustRoundtrip = summarize(timeSamples(() => {
      roundtrip(text)
    }, rounds))
    const jsClone = summarize(timeSamples(() => {
      structuredClone(doc)
    }, rounds))
    const rustClone = summarize(timeSamples(() => {
      snapshot.clone_value()
    }, rounds))

    if (!snapshot.has_snapshot()) {
      throw new Error(`${label}: the Rust snapshot clone did not retain a value`)
    }
    if (api.doc_hash_json(snapshot.snapshot_json()) !== expectedHash) {
      throw new Error(`${label}: the Rust snapshot clone changed the document`)
    }

    return {
      label,
      bytes: new TextEncoder().encode(text).byteLength,
      rounds,
      jsRoundtrip,
      rustRoundtrip,
      jsClone,
      rustClone,
    }
  } finally {
    snapshot.free()
  }
}

/** One console line per measurement, so a node log and a browser console read alike. */
export function formatMeasurement(measurement: CrossingMeasurement): string {
  const ms = (value: number) => `${value.toFixed(3)}ms`
  return `[doc-bench] ${measurement.label} bytes=${measurement.bytes} rounds=${measurement.rounds} `
    + `js_roundtrip median=${ms(measurement.jsRoundtrip.medianMs)} p95=${ms(measurement.jsRoundtrip.p95Ms)} `
    + `rust_roundtrip median=${ms(measurement.rustRoundtrip.medianMs)} p95=${ms(measurement.rustRoundtrip.p95Ms)} `
    + `js_clone median=${ms(measurement.jsClone.medianMs)} p95=${ms(measurement.jsClone.p95Ms)} `
    + `rust_clone median=${ms(measurement.rustClone.medianMs)} p95=${ms(measurement.rustClone.p95Ms)}`
}
