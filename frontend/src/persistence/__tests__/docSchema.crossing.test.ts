// The JSON crossing in `docSchema`: what the TS edge must guard before a
// document reaches the Rust gate, and what it must not over-restrict.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { loadPartDoc, loadPartDocText, MAX_FEATURES } from '@/persistence/docSchema'
import { installPartLoadWasm } from '@/persistence/partLoad'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'

const LEGACY_MARKER = '\u0000oversolved-deep-marker-6f2a'

afterEach(() => {
  installPartLoadWasm(loadDocWasmNode())
  vi.restoreAllMocks()
})

describe('the JSON crossing guards what JSON cannot carry', () => {
  it('refuses a cyclic YAML document by name instead of throwing', () => {
    // A YAML self-alias is a cyclic object; JSON and the loader's walk both
    // reject it, but as a named DocLoadError.
    let result: ReturnType<typeof loadPartDocText> | undefined
    expect(() => { result = loadPartDocText('kind: part\nfeatures: []\njunk: &a\n  self: *a\n') }).not.toThrow()
    expect(result?.ok).toBe(false)
    if (result === undefined || result.ok) return
    expect(result.error.field).toBe('junk.self')
    expect(result.error.message).toContain('cycle')
  })

  it('refuses a cyclic document passed as a value, by name', () => {
    const junk: Record<string, unknown> = {}
    junk.self = junk
    const result = loadPartDoc({ version: 1, kind: 'part', features: [], junk })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('junk.self')
  })

  it('turns a throwing read into a named refusal, never an exception', () => {
    const junk = {
      get boom(): never {
        throw new Error('boom')
      },
    }
    const result = loadPartDoc({ version: 1, kind: 'part', features: [], junk })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('document')
    expect(result.error.message).toContain('boom')
  })

  it('lets a large unknown list through, because the validator does not cap it', () => {
    const junk = Array.from({ length: 10_001 }, (_, index) => index)
    const result = loadPartDoc({ version: 1, kind: 'part', features: [], junk })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect((result.doc as { junk: number[] }).junk).toHaveLength(10_001)
  })

  it('refuses a features list past its cap with the validator message', () => {
    const features = Array.from({ length: MAX_FEATURES + 1 }, (_, index) => ({ id: `f${index}`, kind: 'origin' }))
    const result = loadPartDoc({ version: 1, kind: 'part', features })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('features')
    expect(result.error.message).toBe('has 10001 entries, the limit is 10000')
  })

  it('refuses an initial param list past its cap with the validator message', () => {
    const result = loadPartDoc({
      version: 1,
      kind: 'part',
      features: [{
        id: 'sk1', kind: 'sketch',
        initial: { line1: Array.from({ length: 133 }, () => 0) },
        entities: [{ id: 'line1', kind: 'line' }],
      }],
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('features[0].initial.line1')
    expect(result.error.message).toBe('has 133 entries, the limit is 132')
  })

  it('survives a document carrying the old literal marker key', () => {
    // A deep ignored value makes the loader use a marker at all; the authored
    // object spelled like the old marker must still come back as itself.
    const root: Record<string, unknown> = {}
    let deep = root
    for (let index = 0; index < 100; index++) {
      deep.child = {}
      deep = deep.child as Record<string, unknown>
    }
    const result = loadPartDoc({
      version: 1,
      kind: 'part',
      features: [],
      junk: { deep: root, authored: { [LEGACY_MARKER]: 0 } },
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const junk = (result.doc as { junk: Record<string, unknown> }).junk
    expect(junk.authored).toEqual({ [LEGACY_MARKER]: 0 })
    // The deep chain survives in full even though it crossed as a marker.
    let depth = 0
    let node: unknown = junk.deep
    while (node !== null && typeof node === 'object' && 'child' in (node as Record<string, unknown>)) {
      depth += 1
      node = (node as Record<string, unknown>).child
    }
    expect(depth).toBe(100)
  })

  it('survives an authored marker-shaped object through YAML too', () => {
    const result = loadPartDocText(
      'kind: part\nfeatures: []\njunk: { "\\u0000oversolved-deep-marker-6f2a": 0 }\n',
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect((result.doc as { junk: Record<string, number> }).junk[LEGACY_MARKER]).toBe(0)
  })

  it('refuses a skip list past its cap with the validator message', () => {
    const result = loadPartDoc({
      version: 1,
      kind: 'part',
      features: [{
        id: 'a1', kind: 'linear_pattern',
        linear_pattern: { subject: 'body', source_body: '@b1', count: 2, skip: Array.from({ length: 1001 }, (_, index) => index + 1) },
      }],
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('features[0].linear_pattern.skip')
    expect(result.error.message).toBe('must hold at most 1000 entries, got 1001')
  })

  it('names a missing document package as its own refusal', () => {
    installPartLoadWasm(null)
    const result = loadPartDocText('kind: part\nfeatures: []\n')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('document')
    expect(result.error.message).toBe('the document package is not loaded')
  })

  it('keeps the rungs warnings when validation refuses the document', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const result = loadPartDoc({
      features: [
        { id: 'ex1', kind: 'extrude', distance: 6, extrude: { distance: 9 } },
        { kind: 'sketch' },
      ],
    })
    expect(result.ok).toBe(false)
    const messages = warn.mock.calls.map(call => String(call[0])).join('\n')
    expect(messages).toContain('extrude.distance')
  })
})
