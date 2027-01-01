import { describe, expect, it } from 'vitest'
import type { AssemblyLeaf } from '@/kernel/assemblyBundle'
import type { Transform3D } from '@/types/cad'
import {
  planLeafPicks,
  resolveLeafPick,
  workerPickOf,
  type LeafPickContext,
} from '@/utils/assemblyLeafPicks'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'

function at(tx: number, ty = 0, tz = 0): Transform3D {
  return { ...IDENTITY_TRANSFORM, tx, ty, tz }
}

function leaf(
  doc_id: string,
  transform: Transform3D,
  path?: string,
  visible = true,
): AssemblyLeaf {
  return { doc_id, transform, visible, ...(path !== undefined && { path }) }
}

function context(overrides: Partial<LeafPickContext> = {}): LeafPickContext {
  return {
    transforms: {
      direct: at(5),
      sub: at(500),
      top: at(700),
    },
    leaves: {
      direct: [leaf('doc-direct', at(40))],
      sub: [
        leaf('doc-left', at(100, 0, 10), 'left'),
        leaf('doc-right', at(200, 0, 20), 'right'),
        leaf('doc-child-hidden', at(300), 'hidden', false),
      ],
      top: [
        leaf('doc-grand', at(1000, 20, 30), 'sub/grand'),
      ],
    },
    identities: {
      'sub:body_0': { leafPath: 'left', leafBody: 1 },
      'sub:body_1': { leafPath: 'right', leafBody: 0 },
      'top:body_0': { leafPath: 'sub/grand', leafBody: 3 },
    },
    ...overrides,
  }
}

describe('resolveLeafPick', () => {
  it('passes a direct part pick through with its own pose', () => {
    const resolved = resolveLeafPick(
      { handle: 'direct', partIndex: 2, kind: 'face', index: 4 },
      context(),
    )
    expect(resolved).toEqual({
      handle: 'direct',
      doc_id: 'doc-direct',
      transform: at(5),
      partIndex: 2,
      kind: 'face',
      index: 4,
    })
  })

  it('maps a composite face pick to the leaf document, world pose and leaf body', () => {
    const resolved = resolveLeafPick(
      { handle: 'sub', partIndex: 0, kind: 'face', index: 4 },
      context(),
    )
    expect(resolved).toEqual({
      handle: 'sub/left',
      doc_id: 'doc-left',
      transform: at(100, 0, 10),
      partIndex: 1,
      kind: 'face',
      index: 4,
    })
  })

  it('maps a two-level nest to the innermost leaf with the full path', () => {
    const resolved = resolveLeafPick(
      { handle: 'top', partIndex: 0, kind: 'edge', index: 7 },
      context(),
    )
    expect(resolved).toEqual({
      handle: 'top/sub/grand',
      doc_id: 'doc-grand',
      transform: at(1000, 20, 30),
      partIndex: 3,
      kind: 'edge',
      index: 7,
    })
  })

  it('turns a composite whole-instance pick into one group over its visible leaves', () => {
    const resolved = resolveLeafPick({ handle: 'sub', kind: 'body' }, context())
    expect(resolved).toEqual({
      kind: 'group',
      handles: ['sub/left', 'sub/right'],
      leaves: [
        { handle: 'sub/left', doc_id: 'doc-left', transform: at(100, 0, 10) },
        { handle: 'sub/right', doc_id: 'doc-right', transform: at(200, 0, 20) },
      ],
    })
    if (resolved === null || resolved.kind !== 'group') throw new Error('expected group')
    expect(workerPickOf(resolved)).toEqual({ kind: 'group', handles: ['sub/left', 'sub/right'] })
  })

  it('carries part_id through direct, composite element and group leaf picks', () => {
    const ctx = context({
      leaves: {
        direct: [{ ...leaf('doc-direct', at(40)), part_id: 'body_a' }],
        sub: [
          { ...leaf('doc-left', at(100), 'left'), part_id: 'body_left' },
          { ...leaf('doc-right', at(200), 'right'), part_id: 'body_right' },
        ],
        top: [],
      },
    })
    expect(resolveLeafPick({ handle: 'direct', kind: 'body' }, ctx)).toMatchObject({
      doc_id: 'doc-direct', part_id: 'body_a',
    })
    expect(resolveLeafPick({ handle: 'sub', partIndex: 0, kind: 'face', index: 0 }, ctx))
      .toMatchObject({ doc_id: 'doc-left', part_id: 'body_left' })
    expect(resolveLeafPick({ handle: 'sub', kind: 'body' }, ctx)).toMatchObject({
      leaves: [
        expect.objectContaining({ doc_id: 'doc-left', part_id: 'body_left' }),
        expect.objectContaining({ doc_id: 'doc-right', part_id: 'body_right' }),
      ],
    })
  })

  it('keeps a direct part body pick as a direct leaf', () => {
    expect(resolveLeafPick({ handle: 'direct', kind: 'body' }, context())).toEqual({
      handle: 'direct',
      doc_id: 'doc-direct',
      transform: at(5),
      kind: 'body',
    })
  })

  it('carries a settling top-level delta onto direct and composite leaf poses', () => {
    const ctx = context({
      transforms: { direct: at(45), sub: at(560), top: at(700) },
      baseTransforms: { direct: at(40), sub: at(500), top: at(700) },
    })
    const direct = resolveLeafPick({ handle: 'direct', partIndex: 0, kind: 'face', index: 0 }, ctx)
    expect(direct).toMatchObject({ transform: at(45) })
    const element = resolveLeafPick({ handle: 'sub', partIndex: 0, kind: 'face', index: 4 }, ctx)
    expect(element).toMatchObject({ transform: at(160, 0, 10) })
    const group = resolveLeafPick({ handle: 'sub', kind: 'body' }, ctx)
    expect(group).toMatchObject({
      kind: 'group',
      handles: ['sub/left', 'sub/right'],
      leaves: [
        { handle: 'sub/left', transform: at(160, 0, 10) },
        { handle: 'sub/right', transform: at(260, 0, 20) },
      ],
    })
  })

  it('refuses a composite element whose body or leaf does not resolve', () => {
    expect(resolveLeafPick({ handle: 'sub', partIndex: 9, kind: 'face', index: 0 }, context())).toBeNull()
    expect(resolveLeafPick({ handle: 'ghost', kind: 'body' }, context())).toBeNull()
    const missingLeaf = context({ identities: { 'sub:body_0': { leafPath: 'gone', leafBody: 0 } } })
    expect(resolveLeafPick({ handle: 'sub', partIndex: 0, kind: 'face', index: 0 }, missingLeaf)).toBeNull()
  })

  it('returns null when every leaf of a composite is hidden', () => {
    const ctx = context({
      leaves: { sub: [leaf('doc-left', at(100), 'left', false), leaf('doc-right', at(200), 'right', false)] },
    })
    expect(resolveLeafPick({ handle: 'sub', kind: 'body' }, ctx)).toBeNull()
  })
})

describe('planLeafPicks', () => {
  it('dedupes leaf parts across picks and keeps the worker picks in order', () => {
    const plan = planLeafPicks([
      { handle: 'sub', partIndex: 0, kind: 'face', index: 0 },
      { handle: 'sub', partIndex: 0, kind: 'face', index: 1 },
      { handle: 'direct', kind: 'body' },
    ], context())
    expect(plan).not.toBeNull()
    expect(plan!.parts.map(part => part.handle)).toEqual(['sub/left', 'direct'])
    expect(plan!.picks).toEqual([
      { handle: 'sub/left', partIndex: 1, kind: 'face', index: 0 },
      { handle: 'sub/left', partIndex: 1, kind: 'face', index: 1 },
      { handle: 'direct', kind: 'body' },
    ])
  })

  it('fails the whole plan when one pick does not resolve', () => {
    expect(planLeafPicks([
      { handle: 'sub', partIndex: 0, kind: 'face', index: 0 },
      { handle: 'ghost', kind: 'body' },
    ], context())).toBeNull()
  })
})
