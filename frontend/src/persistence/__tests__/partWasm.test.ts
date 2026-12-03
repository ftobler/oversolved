// The browser loader for the part gate: a missing package is retryable, and a
// package that never carries the part engine is a stale build, not "not loaded".
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/wasm-kernel/docWasm', () => ({
  loadDocWasm: vi.fn(),
}))

import { loadDocWasm } from '@/wasm-kernel/docWasm'
import { ensurePartLoadWasm } from '../partWasm'
import { installPartLoadWasm, partLoadWasmInstalled } from '../partLoad'

const loadDocWasmMock = vi.mocked(loadDocWasm)

describe('ensurePartLoadWasm', () => {
  beforeEach(() => {
    loadDocWasmMock.mockReset()
  })

  it('retries a missing package, then installs and shares the loaded one', async () => {
    installPartLoadWasm(null)
    loadDocWasmMock.mockResolvedValueOnce(null)
    expect(await ensurePartLoadWasm()).toBe(false)
    expect(partLoadWasmInstalled()).toBe(false)

    const fake = { PartEngine: { open: () => undefined } } as never
    loadDocWasmMock.mockResolvedValueOnce(fake)
    expect(await ensurePartLoadWasm()).toBe(true)
    expect(partLoadWasmInstalled()).toBe(true)
    // Once installed, later callers share the installed package without a load.
    expect(await ensurePartLoadWasm()).toBe(true)
    expect(loadDocWasmMock).toHaveBeenCalledTimes(2)
    installPartLoadWasm(null)
  })
})
