// The part-schema parity helpers shared by the fixture test and the example
// runs. Rust reads the same document text the TS reader holds, re-serialises
// the typed value and computes both hashes; a mismatch names the document.

import { stableJson } from '@/kernel/builderHash'
import { assemblyAuthoredHashOf, authoredHashOf, docHashOf } from '@/drive/docHash'
import type { AssemblyDoc, PartDoc } from '@/types/cad'
import { loadDocWasmNode } from './loadDocWasmNode'

export interface PartParityOps {
  roundTripPart(json: string): string
  docHashPart(json: string): string
  authoredHashPart(json: string): string
  roundTripAssembly(json: string): string
  docHashAssembly(json: string): string
  authoredHashAssembly(json: string): string
}

/** The parity exports, or a named failure when the package predates them. */
export function partParityOps(): PartParityOps {
  const wasm = loadDocWasmNode()
  const missing = [
    ['part_round_trip', wasm?.part_round_trip],
    ['part_doc_hash', wasm?.part_doc_hash],
    ['part_authored_hash', wasm?.part_authored_hash],
    ['assembly_round_trip', wasm?.assembly_round_trip],
    ['assembly_doc_hash', wasm?.assembly_doc_hash],
    ['assembly_authored_hash', wasm?.assembly_authored_hash],
  ].filter(([, exported]) => exported === undefined).map(([name]) => name)
  if (missing.length > 0) {
    throw new Error(`the doc-wasm package lacks the parity exports: ${missing.join(', ')}; run \`just wasm\``)
  }
  return {
    roundTripPart: json => wasm!.part_round_trip!(json),
    docHashPart: json => wasm!.part_doc_hash!(json),
    authoredHashPart: json => wasm!.part_authored_hash!(json),
    roundTripAssembly: json => wasm!.assembly_round_trip!(json),
    docHashAssembly: json => wasm!.assembly_doc_hash!(json),
    authoredHashAssembly: json => wasm!.assembly_authored_hash!(json),
  }
}

function firstDifference(actual: string, expected: string): string {
  const limit = Math.min(actual.length, expected.length)
  for (let i = 0; i < limit; i++) {
    if (actual[i] !== expected[i]) {
      return `at ${i}: rust ${JSON.stringify(actual.slice(i, i + 40))} ts ${JSON.stringify(expected.slice(i, i + 40))}`
    }
  }
  return `length ${actual.length} vs ${expected.length}`
}

function call<T>(name: string, step: string, fn: () => T): T {
  try {
    return fn()
  } catch (error) {
    throw new Error(`${name}: ${step} failed: ${String(error)}`)
  }
}

/** Assert one part document survives the Rust mirror byte for byte. */
export function checkPartDocParity(wasm: PartParityOps, name: string, doc: PartDoc): void {
  const json = JSON.stringify(doc)
  const stable = stableJson(doc)
  const roundTrip = call(name, 'part_round_trip', () => wasm.roundTripPart(json))
  if (roundTrip !== stable) {
    throw new Error(`${name}: the Rust mirror moved the stable JSON (${firstDifference(roundTrip, stable)})`)
  }
  const hash = docHashOf(doc)
  const rustHash = call(name, 'part_doc_hash', () => wasm.docHashPart(json))
  if (rustHash !== hash) {
    throw new Error(`${name}: doc_hash ${rustHash} does not equal docHashOf ${hash}`)
  }
  const authored = authoredHashOf(doc)
  const rustAuthored = call(name, 'part_authored_hash', () => wasm.authoredHashPart(json))
  if (rustAuthored !== authored) {
    throw new Error(`${name}: authored_hash ${rustAuthored} does not equal authoredHashOf ${authored}`)
  }
}

/** Assert one assembly document survives the Rust mirror byte for byte. */
export function checkAssemblyDocParity(wasm: PartParityOps, name: string, doc: AssemblyDoc): void {
  const json = JSON.stringify(doc)
  const stable = stableJson(doc)
  const roundTrip = call(name, 'assembly_round_trip', () => wasm.roundTripAssembly(json))
  if (roundTrip !== stable) {
    throw new Error(`${name}: the Rust mirror moved the stable JSON (${firstDifference(roundTrip, stable)})`)
  }
  const hash = docHashOf(doc)
  const rustHash = call(name, 'assembly_doc_hash', () => wasm.docHashAssembly(json))
  if (rustHash !== hash) {
    throw new Error(`${name}: doc_hash ${rustHash} does not equal docHashOf ${hash}`)
  }
  const authored = assemblyAuthoredHashOf(doc)
  const rustAuthored = call(name, 'assembly_authored_hash', () => wasm.authoredHashAssembly(json))
  if (rustAuthored !== authored) {
    throw new Error(`${name}: authored_hash ${rustAuthored} does not equal authoredHashOf ${authored}`)
  }
}
