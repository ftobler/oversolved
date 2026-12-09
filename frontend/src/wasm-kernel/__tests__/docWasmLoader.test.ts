// The browser seam of the document package: one memoized promise, the same
// wasm-bindgen init contract as the solvers, and a failed load that is not
// pinned for the session. The dynamic import is stubbed so no binary is needed.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  init: vi.fn(async (_input?: { module_or_path?: unknown }) => {}),
  version: () => 'doc-version',
  hash: (json: string) => `hash:${json}`,
  roundtrip: (json: string) => `roundtrip:${json}`,
  partRoundtrip: (json: string) => `part:${json}`,
  partHash: (json: string) => `part-hash:${json}`,
  partAuthored: (json: string) => `part-authored:${json}`,
  assemblyRoundtrip: (json: string) => `assembly:${json}`,
  assemblyHash: (json: string) => `assembly-hash:${json}`,
  assemblyAuthored: (json: string) => `assembly-authored:${json}`,
  DrawingEngine: class DrawingEngine {},
  AssemblyEngine: class AssemblyEngine {},
  JsonSnapshot: class JsonSnapshot {},
  PartEngine: class PartEngine {},
}))

vi.mock('/wasm-live/doc_wasm.js', () => ({
  default: h.init,
  doc_wasm_version: h.version,
  doc_hash_json: h.hash,
  json_roundtrip: h.roundtrip,
  part_round_trip: h.partRoundtrip,
  part_doc_hash: h.partHash,
  part_authored_hash: h.partAuthored,
  assembly_round_trip: h.assemblyRoundtrip,
  assembly_doc_hash: h.assemblyHash,
  assembly_authored_hash: h.assemblyAuthored,
  DrawingEngine: h.DrawingEngine,
  AssemblyEngine: h.AssemblyEngine,
  JsonSnapshot: h.JsonSnapshot,
  PartEngine: h.PartEngine,
}))

import { loadDocWasm, resetDocWasm } from '../docWasm'
import { resetSolverWasm } from '../solverWasm'

describe('the document package browser loader', () => {
  beforeEach(() => {
    resetSolverWasm()
    resetDocWasm()
    vi.clearAllMocks()
  })

  it('loads once and shares one promise', async () => {
    const first = loadDocWasm('/wasm-live/')
    const second = loadDocWasm('/wasm-live/')
    expect(first).toBe(second)

    const api = await first
    expect(api).not.toBeNull()
    expect(api!.doc_wasm_version()).toBe('doc-version')
    expect(api!.doc_hash_json('{"a":1}')).toBe('hash:{"a":1}')
    expect(api!.DrawingEngine).toBe(h.DrawingEngine)
    expect(api!.AssemblyEngine).toBe(h.AssemblyEngine)
    expect(api!.PartEngine).toBeDefined()
    expect(api!.json_roundtrip?.('{"a":1}')).toBe('roundtrip:{"a":1}')
    expect(api!.part_round_trip?.('{"a":1}')).toBe('part:{"a":1}')
    expect(api!.assembly_round_trip?.('{"a":1}')).toBe('assembly:{"a":1}')
    expect(api!.JsonSnapshot).toBe(h.JsonSnapshot)
    expect(h.init).toHaveBeenCalledTimes(1)
    expect(h.init).toHaveBeenCalledWith({ module_or_path: '/wasm-live/doc_wasm_bg.wasm' })
  })

  it('does not memoize a failed load', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await loadDocWasm('/no-such-wasm-base/')).toBeNull()
    expect(await loadDocWasm('/no-such-wasm-base/')).toBeNull()
    expect(
      error.mock.calls.filter(call => String(call[0]).includes('loading doc_wasm failed')).length,
    ).toBe(2)
  })
})
