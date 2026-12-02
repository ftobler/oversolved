// @vitest-environment node
// The real document package: the nodejs build must load and its exported hash
// must equal the TypeScript canonical `docHashOf` for the same value. This is
// the package's own parity proof; the wider fixture lives in the shared
// stable_json golden that both languages run.
import { describe, it, expect } from 'vitest'
import { docHashOf } from '@/drive/docHash'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { pkgNodeExists, PKG_DOC } from '@/wasm-kernel/loadPkgNode'

// Only a missing build skips; a present package missing an export is a misbuild
// and must fail here.
const docWasm = loadDocWasmNode()
const describeReal = pkgNodeExists(PKG_DOC) ? describe : describe.skip

const FIXTURE = {
  oversolved: 1,
  kind: 'test',
  title: 'Bracket <&> "quoted"',
  features: [
    { id: 'f1', kind: 'sketch', label: 'outline', params: { width: 10.5, height: 0.1 } },
    { id: 'f2', kind: 'extrude', label: 'body', params: { distance: 5, symmetric: true } },
  ],
  empty: null,
  unicode: 'é 😀',
  ordering: { 10: 1, 9: 2, a: 3 },
  // Past 2^53: the literal would fail lint, and both sides see the same rounded
  // double after JSON parsing.
  big: Number('9007199254740993'),
}

describeReal('the doc-wasm package', () => {
  it('loads and reports a version', () => {
    expect(typeof docWasm!.doc_wasm_version()).toBe('string')
    expect(docWasm!.doc_wasm_version().length).toBeGreaterThan(0)
  })

  it('hashes the same JSON text as docHashOf', () => {
    expect(docWasm!.doc_hash_json(JSON.stringify(FIXTURE))).toBe(docHashOf(FIXTURE))
  })

  it('hashes a primitive and an empty object like docHashOf', () => {
    for (const value of [null, true, 5, 0.1, 'x', [], {}]) {
      expect(docWasm!.doc_hash_json(JSON.stringify(value))).toBe(docHashOf(value))
    }
  })

  it('throws on invalid JSON instead of hashing an empty document', () => {
    expect(() => docWasm!.doc_hash_json('{')).toThrow()
  })

  it('round trips JSON text through the phase-0 bench scaffold', () => {
    const text = JSON.stringify(FIXTURE)
    expect(docWasm!.json_roundtrip, 'the package lacks json_roundtrip').toBeTruthy()
    const round = docWasm!.json_roundtrip!(text)
    expect(JSON.parse(round)).toEqual(FIXTURE)
    expect(docWasm!.doc_hash_json(round)).toBe(docWasm!.doc_hash_json(text))
  })

  it('clones a parsed snapshot through the phase-0 bench scaffold', () => {
    const text = JSON.stringify(FIXTURE)
    expect(docWasm!.JsonSnapshot, 'the package lacks JsonSnapshot').toBeTruthy()
    const snapshot = docWasm!.JsonSnapshot!.from_json(text)
    try {
      expect(snapshot.has_snapshot()).toBe(false)
      snapshot.clone_value()
      expect(snapshot.has_snapshot()).toBe(true)
      expect(JSON.parse(snapshot.snapshot_json())).toEqual(FIXTURE)
    } finally {
      snapshot.free()
    }
  })
})
