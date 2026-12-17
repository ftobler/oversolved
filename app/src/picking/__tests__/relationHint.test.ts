import { describe, it, expect } from 'vitest'
import type { PartResult, Mesh3D } from '@/types/cad'
import { makeAncestryQuery } from '@/kernel/query'
import {
  EMPTY_RELATION_SET,
  HintIndex,
  buildCreatorIndex,
  edgeCreatorsOf,
  faceCreatorsOf,
  geometryPickOf,
  hintDrivers,
  mapGeometryPick,
  relationKindOf,
  relatedHints,
  type RelationRuleLike,
} from '@/picking/relationHint'

const faceQuery = (creator: string, part = 'body_b1', extra: string[] = []) =>
  makeAncestryQuery(['@u|uuid-' + creator, `@${creator}`, `@${part}`, ...extra], 'flatface')

const edgeQuery = (creator: string, part = 'body_b1') =>
  makeAncestryQuery(['@u|edge-' + creator, `@${creator}`, `@${part}`], 'straightedge')

function meshWith(overrides: Partial<Mesh3D> = {}): Mesh3D {
  return { vertices: [], faces: [], ...overrides }
}

describe('hintDrivers', () => {
  it('reads the selection as the drivers', () => {
    expect(hintDrivers(new Set(['@ex1', '?0;:flatface']))).toEqual(['@ex1', '?0;:flatface'])
  })

  it('an empty selection has no drivers', () => {
    expect(hintDrivers(new Set())).toEqual([])
  })
})

describe('relationKindOf', () => {
  const ctx = {
    featureKinds: new Map([
      ['ex1', 'feature'],
      ['sk1', 'sketch'],
      ['hx1', 'sketch'],
    ] as const),
    partHandles: new Set(['p1']),
    mateIds: new Set(['m1']),
  }

  it('classifies a face and an edge query by its type restriction', () => {
    expect(relationKindOf(faceQuery('ex1'), ctx)).toBe('face')
    expect(relationKindOf(edgeQuery('ex1'), ctx)).toBe('edge')
  })

  it('classifies feature, sketch and helix rows', () => {
    expect(relationKindOf('@ex1', ctx)).toBe('feature')
    expect(relationKindOf('@sk1', ctx)).toBe('sketch')
    expect(relationKindOf('@hx1', ctx)).toBe('sketch')
  })

  it('classifies assembly part handles and mate ids', () => {
    expect(relationKindOf('p1', ctx)).toBe('part')
    expect(relationKindOf('m1', ctx)).toBe('mate')
  })

  it('builtins, unknown ids and malformed queries relate nothing', () => {
    expect(relationKindOf('@builtin_origin', ctx)).toBeNull()
    expect(relationKindOf('@builtin_plane_top', ctx)).toBeNull()
    expect(relationKindOf('@unknown', ctx)).toBeNull()
    expect(relationKindOf('?not-a-query', ctx)).toBeNull()
    expect(relationKindOf('', ctx)).toBeNull()
  })
})

describe('relatedHints core', () => {
  const ctx = {
    featureKinds: new Map([
      ['a', 'feature'],
      ['b', 'feature'],
      ['sk', 'sketch'],
    ] as const),
  }

  const rule = (
    id: string,
    from: 'feature' | 'sketch' | 'face' | 'edge' | 'part' | 'mate',
    to: 'feature' | 'sketch' | 'face' | 'edge' | 'part' | 'mate',
    targets: Record<string, string[]>,
    show: readonly ('tree' | 'viewport')[] = ['tree'],
    enabled = true,
  ): RelationRuleLike<typeof ctx> => ({
    id, from, to, show, enabled, related: (driver) => targets[driver] ?? [],
  })

  it('one selected driver yields its targets in the requested buckets', () => {
    const hints = relatedHints(['@a'], [rule('a->b', 'feature', 'feature', { '@a': ['b'] })], ctx)
    expect(hints.tree).toEqual(new Set(['@b']))
    expect(hints.viewport).toEqual(new Set())
  })

  it('several drivers union their answers', () => {
    const hints = relatedHints(
      ['@a', '@b'],
      [rule('a->b', 'feature', 'feature', { '@a': ['x'], '@b': ['x', 'y'] })],
      ctx,
    )
    expect(hints.tree).toEqual(new Set(['@x', '@y']))
  })

  it('a driver is never its own target', () => {
    const hints = relatedHints(['@a'], [rule('a->a', 'feature', 'feature', { '@a': ['a', 'b'] })], ctx)
    expect(hints.tree).toEqual(new Set(['@b']))
  })

  it('a rule may target another selected driver, keeping .selected.related possible', () => {
    const hints = relatedHints(
      ['@a', '@b'],
      [rule('a->b', 'feature', 'feature', { '@a': ['b'], '@b': [] })],
      ctx,
    )
    expect(hints.tree).toEqual(new Set(['@b']))
  })

  it('a disabled rule contributes nothing', () => {
    const hints = relatedHints(
      ['@a'],
      [rule('a->b', 'feature', 'feature', { '@a': ['b'] }, ['tree'], false)],
      ctx,
    )
    expect(hints.tree).toBe(EMPTY_RELATION_SET)
  })

  it('a rule only runs for its own driver kind', () => {
    const hints = relatedHints(['@sk'], [rule('a->b', 'feature', 'feature', { '@sk': ['b'] })], ctx)
    expect(hints.tree).toBe(EMPTY_RELATION_SET)
  })

  it('an empty answer is the shared empty set by reference', () => {
    const first = relatedHints(['@a'], [rule('a->b', 'feature', 'feature', {})], ctx)
    const second = relatedHints(['@b'], [rule('a->b', 'feature', 'feature', {})], ctx)
    expect(first.tree).toBe(EMPTY_RELATION_SET)
    expect(first.viewport).toBe(EMPTY_RELATION_SET)
    expect(second.tree).toBe(first.tree)
  })

  it('no drivers is the shared empty answer', () => {
    expect(relatedHints([], [rule('a->b', 'feature', 'feature', { '@a': ['b'] })], ctx).tree)
      .toBe(EMPTY_RELATION_SET)
  })
})

describe('relatedHints tree row spelling', () => {
  const ctx = {
    featureKinds: new Map([['a', 'feature']] as const),
    partHandles: new Set(['p1']),
  }

  const ruleToPart = (row?: 'ref' | 'bare'): RelationRuleLike<typeof ctx> => ({
    id: 'a->p', from: 'feature', to: 'part', show: ['tree'], enabled: true, row,
    related: () => ['p1'],
  })

  it("a rule marked row: 'ref' spells a part target as the row's @id", () => {
    expect(relatedHints(['@a'], [ruleToPart('ref')], ctx).tree).toEqual(new Set(['@p1']))
  })

  it('a part target stays bare by default, so the assembly rules are unchanged', () => {
    expect(relatedHints(['@a'], [ruleToPart()], ctx).tree).toEqual(new Set(['p1']))
  })

  it('feature and sketch targets keep their @id default', () => {
    const toFeature: RelationRuleLike<typeof ctx> = {
      id: 'a->b', from: 'feature', to: 'feature', show: ['tree'], enabled: true,
      related: () => ['b'],
    }
    expect(relatedHints(['@a'], [toFeature], ctx).tree).toEqual(new Set(['@b']))
  })

  it("an explicit row: 'bare' strips the sigil off a feature target", () => {
    const bare: RelationRuleLike<typeof ctx> = {
      id: 'a->b', from: 'feature', to: 'feature', show: ['tree'], enabled: true, row: 'bare',
      related: () => ['b'],
    }
    expect(relatedHints(['@a'], [bare], ctx).tree).toEqual(new Set(['b']))
  })
})

describe('relatedHints pick paint', () => {
  const ctx = {
    featureKinds: new Map([['a', 'feature'], ['b', 'feature']] as const),
    failedPicks: new Set(['?two;e']),
  }

  const pickRule = (targets: Record<string, string[]>): RelationRuleLike<typeof ctx> => ({
    id: 'a->picks', from: 'feature', to: 'edge', show: ['viewport'], enabled: true,
    paint: 'pick', related: (driver) => targets[driver] ?? [],
  })
  const creatorRule = (targets: Record<string, string[]>): RelationRuleLike<typeof ctx> => ({
    id: 'a->faces', from: 'feature', to: 'feature', show: ['viewport'], enabled: true,
    related: (driver) => targets[driver] ?? [],
  })

  it('a pick-paint rule lands in the picked set, not among the creator ids', () => {
    const hints = relatedHints(['@a'], [pickRule({ '@a': ['?one;e'] })], ctx)
    expect(hints.picked).toEqual(new Set(['?one;e']))
    expect(hints.viewport).toBe(EMPTY_RELATION_SET)
  })

  it('a target the ctx marks failed splits into the failure set', () => {
    const hints = relatedHints(['@a'], [pickRule({ '@a': ['?one;e', '?two;e'] })], ctx)
    expect(hints.picked).toEqual(new Set(['?one;e']))
    expect(hints.failedPicks).toEqual(new Set(['?two;e']))
  })

  it('a focus id runs only the pick-paint rules', () => {
    // The open editor's feature is acted on without being selected. It should
    // show its own picks, not tint every face it created.
    const hints = relatedHints(
      [],
      [pickRule({ '@a': ['?one;e'] }), creatorRule({ '@a': ['a'] })],
      ctx,
      ['@a'],
    )
    expect(hints.picked).toEqual(new Set(['?one;e']))
    expect(hints.viewport).toBe(EMPTY_RELATION_SET)
  })

  it('focus and selection answers union', () => {
    const hints = relatedHints(
      ['@b'],
      [pickRule({ '@a': ['?one;e'], '@b': ['?two;e'] })],
      ctx,
      ['@a'],
    )
    expect(hints.failedPicks).toEqual(new Set(['?two;e']))
  })
})

describe('faceCreatorsOf', () => {
  it('prefers face_created_by when it is aligned', () => {
    const mesh = meshWith({
      face_queries: [faceQuery('fromQuery1'), faceQuery('fromQuery2')],
      face_created_by: ['fromField1', 'fromField2'],
    })
    expect(faceCreatorsOf(mesh, 'bodyCreator')).toEqual(['fromField1', 'fromField2'])
  })

  it('falls back to the query lineage when the array is absent', () => {
    const mesh = meshWith({ face_queries: [faceQuery('ex1'), faceQuery('cut1')] })
    expect(faceCreatorsOf(mesh, 'bodyCreator')).toEqual(['ex1', 'cut1'])
  })

  it('falls back to the body creator for an empty placeholder', () => {
    const mesh = meshWith({ face_queries: ['', faceQuery('ex1')] })
    expect(faceCreatorsOf(mesh, 'bodyCreator')).toEqual(['bodyCreator', 'ex1'])
  })

  it('counts tail faces triangle_to_face references beyond both arrays', () => {
    const mesh = meshWith({
      faces: new Uint32Array(6),
      triangle_to_face: [0, 2],
      face_queries: ['q0'],
      face_data: [{}] as never,
      face_created_by: ['ex1', 'ex1', 'fi1'],
    })
    expect(faceCreatorsOf(mesh, 'bodyCreator')).toEqual(['ex1', 'ex1', 'fi1'])
  })

  it('ignores a misaligned array instead of shifting creators by one', () => {
    const mesh = meshWith({
      face_queries: [faceQuery('ex1'), faceQuery('cut1')],
      face_created_by: ['only-one'],
    })
    expect(faceCreatorsOf(mesh, 'bodyCreator')).toEqual(['ex1', 'cut1'])
  })
})

describe('edgeCreatorsOf', () => {
  function part(overrides: Partial<PartResult> = {}): PartResult {
    return { id: 'b1', created_by: 'bodyCreator', modified_by: [], ...overrides }
  }

  it('prefers edge_created_by when aligned', () => {
    expect(edgeCreatorsOf(part({
      edge_queries: [edgeQuery('fromQuery')],
      edge_created_by: ['fromField'],
    }))).toEqual(['fromField'])
  })

  it('falls back to the lineage and then the body creator', () => {
    expect(edgeCreatorsOf(part({ edge_queries: [edgeQuery('ex1'), ''] })))
      .toEqual(['ex1', 'bodyCreator'])
  })
})

describe('buildCreatorIndex', () => {
  it('answers every creator of a query shared by two primitives', () => {
    const shared = faceQuery('ex1')
    const index = buildCreatorIndex({
      b1: {
        id: 'b1', created_by: 'ex1', modified_by: [],
        mesh: meshWith({ face_queries: [shared], face_created_by: ['ex1'] }),
      },
      b2: {
        id: 'b2', created_by: 'cut1', modified_by: [],
        mesh: meshWith({ face_queries: [shared], face_created_by: ['cut1'] }),
      },
    })
    expect(new Set(index(shared))).toEqual(new Set(['ex1', 'cut1']))
  })

  it('answers nothing for a query no body owns', () => {
    const index = buildCreatorIndex({})
    expect(index(faceQuery('ex1'))).toEqual([])
  })
})

describe('mapGeometryPick', () => {
  it('maps a face: wrapper and a raw edge query to the creator feature ref', () => {
    const face = faceQuery('ex3')
    const edge = edgeQuery('ex3')
    const index = buildCreatorIndex({
      b1: {
        id: 'b1', created_by: 'ex3', modified_by: [],
        mesh: meshWith({ face_queries: [face], face_created_by: ['ex3'] }),
        edge_queries: [edge], edge_created_by: ['ex3'],
      },
    })
    expect(mapGeometryPick(`face:ex3:${face}`, index)).toEqual({ id: '@ex3', origin: 'face' })
    expect(mapGeometryPick(`edge:ex3:${edge}`, index)).toEqual({ id: '@ex3', origin: 'edge' })
    expect(mapGeometryPick(edge, index)).toEqual({ id: '@ex3', origin: 'edge' })
  })

  it('uses the primitive own creator over its query ancestry', () => {
    const shared = faceQuery('ex1')
    const index = buildCreatorIndex({
      b1: {
        id: 'b1', created_by: 'ex1', modified_by: [],
        mesh: meshWith({ face_queries: [shared], face_created_by: ['fi1'] }),
      },
    })
    expect(mapGeometryPick(`face:ex1:${shared}`, index)).toEqual({ id: '@fi1', origin: 'face' })
  })

  it('maps topo-fallback face and edge ids by their aligned creator index', () => {
    const index = buildCreatorIndex({
      body_b1: {
        // A production tessellateParts body record has no id field: the record
        // key is the partId the viewport fallback query carries.
        created_by: 'ex3', modified_by: [],
        mesh: meshWith({
          face_queries: [],
          face_data: [{}, {}] as never,
          face_created_by: ['ex3', 'fi1'],
        }),
        edges: [{}, {}] as never,
        edge_queries: [],
        edge_created_by: ['ex3', 'fi1'],
      } as unknown as PartResult,
    })
    expect(mapGeometryPick('@body_b1/face/0', index)).toEqual({ id: '@ex3', origin: 'face' })
    expect(mapGeometryPick('@body_b1/face/1', index)).toEqual({ id: '@fi1', origin: 'face' })
    expect(mapGeometryPick('@body_b1/edge/0', index)).toEqual({ id: '@ex3', origin: 'edge' })
    expect(mapGeometryPick('@body_b1/edge/1', index)).toEqual({ id: '@fi1', origin: 'edge' })
    expect(mapGeometryPick('@stale-id/face/0', index)).toEqual({ id: '@stale-id/face/0', origin: 'face' })
  })

  it('leaves an id that names no face or edge untouched', () => {
    const index = buildCreatorIndex({})
    expect(geometryPickOf('@ex3')).toBeNull()
    expect(geometryPickOf('entity:sk1:l1')).toBeNull()
    expect(mapGeometryPick('@ex3', index)).toEqual({ id: '@ex3', origin: null })
  })
})

describe('HintIndex', () => {
  it('returns the shared none array when no hinted feature is on the body', () => {
    const index = new HintIndex(['ex1', 'ex1', 'cut1'])
    expect(index.compute(new Set(['other']))).toBe(index.none)
    expect(index.compute(new Set())).toBe(index.none)
  })

  it('flags exactly the faces a hinted feature created', () => {
    const index = new HintIndex(['ex1', 'cut1', 'ex1', 'cut1'])
    expect(index.compute(new Set(['cut1']))).toEqual([false, true, false, true])
  })

  it('flags every copy of a pattern-owned face', () => {
    const index = new HintIndex(['pat1', 'ex1', 'pat1'])
    expect(index.compute(new Set(['pat1']))).toEqual([true, false, true])
  })
})
