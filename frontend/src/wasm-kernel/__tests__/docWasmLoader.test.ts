// The browser seam of the document package: one memoized promise, the same
// wasm-bindgen init contract as the solvers, and a failed load that is not
// pinned for the session. The dynamic import is stubbed so no binary is needed.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  init: vi.fn(async (_input?: { module_or_path?: unknown }) => {}),
  version: () => 'doc-version',
  hash: (json: string) => `hash:${json}`,
  roundtrip: (json: string) => `roundtrip:${json}`,
  DrawingEngine: class DrawingEngine {},
  JsonSnapshot: class JsonSnapshot {},
}))

vi.mock('/wasm-live/doc_wasm.js', () => ({
  default: h.init,
  doc_wasm_version: h.version,
  doc_hash_json: h.hash,
  json_roundtrip: h.roundtrip,
  DrawingEngine: h.DrawingEngine,
  JsonSnapshot: h.JsonSnapshot,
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
    expect(api!.json_roundtrip?.('{"a":1}')).toBe('roundtrip:{"a":1}')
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
