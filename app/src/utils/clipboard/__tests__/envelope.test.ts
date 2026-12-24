import { describe, expect, it } from 'vitest'
import { buildSketchClip, parseClip, serializeClip } from '@/utils/clipboard/sketchClipboard'
import { buildAssemblyClip, parseAssemblyClip, serializeAssemblyClip } from '@/utils/clipboard/assemblyClipboard'
import { checkEnvelope, foreignKind } from '@/utils/clipboard/envelope'
import type { AssemblyDoc, SketchFeature } from '@/types/cad'

const SKETCH: SketchFeature = {
  id: 's1',
  kind: 'sketch',
  plane: 'XY',
  entities: [{ id: 'l', kind: 'line' }],
  initial: { l: [0, 0, 10, 0] },
  constraints: [],
} as unknown as SketchFeature

const ASSEMBLY: AssemblyDoc = {
  kind: 'assembly',
  features: [{
    id: 'f1', kind: 'part_instance',
    instance: { handle: 'p1', doc_id: 'd1', doc_rev: 1, transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 } },
  }],
}

describe('clipboard envelope', () => {
  it('refuses a sketch clip in an assembly, naming the kind in words', () => {
    const built = buildSketchClip(SKETCH, ['l'])
    if ('reason' in built) throw new Error(built.reason)
    expect(parseAssemblyClip(serializeClip(built.clip))).toEqual({
      reason: 'The clipboard holds sketch geometry, which cannot be pasted into an assembly.',
    })
  })

  it('refuses an assembly clip in a sketch, naming the kind in words', () => {
    const built = buildAssemblyClip(ASSEMBLY, ['p1'], {}, 'ws', null)!
    expect(parseClip(serializeAssemblyClip(built.clip))).toEqual({
      reason: 'The clipboard holds assembly parts, which cannot be pasted into a sketch.',
    })
  })

  it('reads a newer format and an unknown kind as their own refusals', () => {
    const messages = { notOurs: 'not ours', noun: 'parts' }
    expect(checkEnvelope({ oversolved: 2, kind: 'assembly-parts' }, 'assembly-parts', messages)).toEqual({
      ok: false,
      reason: 'The clipboard holds parts from a newer Oversolved (format 2); this version reads format 1.',
    })
    expect(checkEnvelope({ oversolved: 1 }, 'assembly-parts', messages)).toEqual({ ok: false, reason: 'not ours' })
    expect(checkEnvelope([1], 'assembly-parts', messages)).toEqual({ ok: false, reason: 'not ours' })
    expect(foreignKind('feature', 'sketch-entities')).toBe(
      'The clipboard holds feature, which cannot be pasted into a sketch.',
    )
  })
})
