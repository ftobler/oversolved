// The MCP part-run derive binding: one `sources` map binds every source a part
// derives, recursively; unbound sources and cycles are refused by name before
// any kernel work starts.
import { describe, it, expect } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { CURRENT_DOC_VERSION } from '@/persistence/docSchema'
import { DocHandleStore } from '../docHandleStore'
import { docHashOf } from '../docHash'
import { resolvePartDoc, resolveDoc } from '../mcpDocRef'

function part(features: unknown[] = []): PartDoc {
  return { version: 1, kind: 'part', features } as PartDoc
}
function derive(id: string, source: string): PartDoc {
  return part([{ id, kind: 'derive_part', label: id, derive_part: { source } } as never])
}

describe('MCP part sources binding', () => {
  it('resolves bound source parts and stamps them', () => {
    const store = new DocHandleStore()
    const source = part()
    const host = derive('dv1', 'src')
    const resolved = resolvePartDoc(host, { src: { doc: source } }, store)
    expect(resolved).toMatchObject({ ok: true, kind: 'part', docHash: docHashOf(host) })
    if (!resolved.ok || resolved.kind !== 'part') throw new Error('unreachable')
    expect(resolved.sources.src).toEqual({ ...source, version: CURRENT_DOC_VERSION })
  })

  it('refuses a source the run did not bind, listing the bound ids', () => {
    const resolved = resolvePartDoc(derive('dv1', 'src'), undefined, new DocHandleStore())
    expect(resolved.ok).toBe(false)
    if (resolved.ok) throw new Error('unreachable')
    expect(resolved.error).toContain('unbound derive source(s): src')
    expect(resolved.error).toContain('bound sources: none')
    expect(resolved.error).toContain('`sources`')
  })

  it('binds a derive of a derive recursively', () => {
    const resolved = resolvePartDoc(
      derive('dv1', 'mid'),
      { mid: { doc: derive('dv2', 'base') }, base: { doc: part() } },
      new DocHandleStore(),
    )
    expect(resolved.ok).toBe(true)
    if (!resolved.ok || resolved.kind !== 'part') throw new Error('unreachable')
    expect(Object.keys(resolved.sources).sort()).toEqual(['base', 'mid'])
  })

  it('refuses an unbound source a bound source derives', () => {
    const resolved = resolvePartDoc(
      derive('dv1', 'mid'),
      { mid: { doc: derive('dv2', 'base') } },
      new DocHandleStore(),
    )
    expect(resolved.ok).toBe(false)
    if (resolved.ok) throw new Error('unreachable')
    expect(resolved.error).toContain('unbound derive source(s): base')
    expect(resolved.error).toContain('bound sources: mid')
  })

  it('refuses a derive cycle among bound parts with its path', () => {
    const resolved = resolvePartDoc(
      derive('dv0', 'b'),
      { b: { doc: derive('dv1', 'c') }, c: { doc: derive('dv2', 'b') } },
      new DocHandleStore(),
    )
    expect(resolved.ok).toBe(false)
    if (resolved.ok) throw new Error('unreachable')
    expect(resolved.error).toBe('circular derive: b, c, b')
  })

  it('refuses a drawing or assembly bound as a derive source', () => {
    const assembly = { version: 1, kind: 'assembly', features: [] } as unknown
    const bound = resolvePartDoc(derive('dv1', 'asm'), { asm: { doc: assembly } }, new DocHandleStore())
    expect(bound.ok).toBe(false)
    if (bound.ok) throw new Error('unreachable')
    expect(bound.error).toContain('sources.asm')
    expect(bound.error).toContain('assembly')
  })

  it('resolves a part docHash with its sources binding', () => {
    const store = new DocHandleStore()
    const source = part()
    const host = derive('dv1', 'src')
    const handle = store.put(host)
    const resolved = resolveDoc({ docHash: handle, sources: { src: { doc: source } } }, store)
    expect(resolved).toMatchObject({ ok: true, kind: 'part', docHash: handle })
    const missing = resolveDoc({ docHash: handle }, store)
    expect(missing.ok).toBe(false)
  })
})
