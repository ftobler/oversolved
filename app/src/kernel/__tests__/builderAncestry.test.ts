import { describe, it, expect } from 'vitest'
import {
  build,
  edgeAncestryPayload,
  RESTORE_OWNER,
  type BuildDeps,
} from '../builder'
import { resolve3dGeometry, projectTo2d } from '../features/projectionLowering'
import type { BuildState, FeatureCheckpoint, PartSolid } from '../types3d'
import { makeDeps } from '../builderTestUtils'
import { registerPartBrepFromMeta } from '../builderAncestry'
import { Repository, makeAncestryQuery, constructionUuidToken, classifiersOfQuery } from '../query'

describe('edgeAncestryPayload (projection round-trip)', () => {
  const XY = { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0] }

  it('carries ellipse semi-axes so a resolved elliptical edge can be projected', () => {
    // Regression: the payload used to omit a/b, so resolve3dGeometry returned
    // null for a registered elliptical edge and the projection silently failed.
    const edge = {
      kind: 'ellipse', center: [0, 0, 0], a: 4, b: 2,
      axis: [0, 0, 1], x_axis: [1, 0, 0], angle_start: 0, angle_end: 2 * Math.PI,
    }
    const payload = edgeAncestryPayload(edge, '@body_1', '@cut1', 3)
    expect(payload.a).toBe(4)
    expect(payload.b).toBe(2)

    // The payload (as globalRepo would hand it back) must resolve to 3D ellipse
    // geometry and project to a 5-param ellipse on a coplanar sketch plane.
    const g = resolve3dGeometry({ type: 'edge', ...payload })
    expect(g?.kindH).toBe('ellipse')
    const out = projectTo2d(g!, XY)
    expect(out?.kind).toBe('ellipse')
    expect(out?.params).toHaveLength(5)
  })

  it('still carries radius for circle/arc edges', () => {
    const payload = edgeAncestryPayload(
      { kind: 'circle', center: [1, 2, 0], radius: 5, axis: [0, 0, 1], x_axis: [1, 0, 0] },
      '@body_1', '@ex1', 0,
    )
    expect(payload.radius).toBe(5)
    expect(payload.type).toBe('edge')
  })

  it('carries the sampled polyline of a spline edge so it can be projected', () => {
    // Regression: the payload used to omit `points`, so a registered spline edge
    // resolved to nothing and the projection fell back to an all-zero curve.
    const points = [[0, 0, 0], [3, 6, 0], [7, 6, 0], [10, 0, 0]]
    const payload = edgeAncestryPayload({ kind: 'spline', points }, '@body_1', '@ex1', 2)
    expect(payload.points).toEqual(points)

    const g = resolve3dGeometry({ type: 'edge', ...payload })
    expect(g?.kindH).toBe('spline')
    const out = projectTo2d(g!, XY)
    expect(out?.kind).toBe('spline')
    expect(out?.params).toHaveLength(8)
    // The fitted cubic is pinned to the projected first/last samples.
    expect(out?.params.slice(0, 2)).toEqual([0, 0])
    expect(out?.params.slice(6, 8)).toEqual([10, 0])
  })
})

describe('B-rep edge registration carries the classifiers of its own query', () => {
  const part = {
    id: 'body_ex1', created_by: 'ex1', modified_by: [], shape: null, sketch_id: '',
    brep_diff: null, profile_queries: [],
  } as unknown as PartSolid
  const edges = [
    { kind: 'line', start: [0, 0, 0], end: [10, 0, 0] },
    { kind: 'line', start: [0, 0, 5], end: [10, 0, 5] },
  ]

  it('registers the cls_* set minted into the edge query, not []', () => {
    // The registered payload used to be [] for every OCC edge while the query
    // carried @cls_* tokens, so the classifier tier had no evidence on edges.
    const repo = new Repository()
    registerPartBrepFromMeta(repo, part, {
      edges,
      edge_queries: [
        makeAncestryQuery(['@ex1', '@body_ex1', '@cls_zn'], 'straightedge'),
        makeAncestryQuery(['@ex1', '@body_ex1', '@cls_zp'], 'straightedge'),
      ],
    })
    const byIndex = (i: number) => [...repo.elements.values()].find(
      (e) => (e as { edge_index?: number }).edge_index === i,
    ) as { classifiers: string[] }
    expect(byIndex(0).classifiers).toEqual(['cls_zn'])
    expect(byIndex(1).classifiers).toEqual(['cls_zp'])

    // ... so the two lineage-sharing edges are told apart by their classifier.
    const q = makeAncestryQuery(['@ex1', '@body_ex1', '@cls_zp'], 'straightedge')
    expect((repo.query(q) as { edge_index: number }).edge_index).toBe(1)
  })

  it('a dead-uuid edge query whose classifiers contradict every sibling misses', () => {
    // With real evidence on edges, a stale pick no longer resolves a sibling as
    // "no evidence": it goes red instead of actuating a different edge.
    const repo = new Repository()
    registerPartBrepFromMeta(repo, part, {
      edges,
      edge_queries: [
        makeAncestryQuery(['@ex1', '@body_ex1', '@cls_zn'], 'straightedge'),
        makeAncestryQuery(['@ex1', '@body_ex1', '@cls_zp'], 'straightedge'),
      ],
    })
    const stale = makeAncestryQuery([constructionUuidToken('e_dead'), '@ex1', '@body_ex1', '@cls_xp'], 'straightedge')
    expect(repo.query(stale)).toBeNull()
    expect(repo._lastTier).toBe('miss')
  })
})

describe('B-rep face registration carries the analytic surface frame', () => {
  const part = {
    id: 'body_ex1', created_by: 'ex1', modified_by: [], shape: null, sketch_id: '',
    brep_diff: null, profile_queries: [],
  } as unknown as PartSolid

  // A cylinder face whose area centroid is off its axis, the shape a partially
  // wrapped wall has: the frame is the only place the true axis line lives.
  const cylinderFace = {
    centroid: [9, 9, 4], normal: [1, 0, 0], area: 1, surface_type: 'cylinderface',
    axis: [0, 0, 1],
    surface_frame: { origin: [5, 5, 0], axis: [0, 0, 1], radius: 2 },
  }
  const flatFace = {
    centroid: [0, 0, 0], normal: [0, 0, 1], area: 1, surface_type: 'flatface',
  }

  function registeredFaces(): Array<Record<string, unknown>> {
    const repo = new Repository()
    registerPartBrepFromMeta(repo, part, {
      mesh: {
        vertices: [], faces: [], triangle_to_face: [], face_queries: [],
        face_data: [cylinderFace, flatFace],
      },
    })
    const byIndex = (i: number): Record<string, unknown> => [...repo.elements.values()].find(
      (e) => (e as { face_index?: number }).face_index === i,
    ) as Record<string, unknown>
    return [byIndex(0), byIndex(1)]
  }

  it('registers the frame and keeps the centroid a stated fact, with no origin', () => {
    const [cylinder] = registeredFaces()
    // A curved face's axis and origin come only from its analytic surface: the
    // centroid is recorded as `centroid`, never as a usable `origin`.
    expect('origin' in cylinder).toBe(false)
    expect(cylinder.centroid).toEqual([9, 9, 4])
    // The axis consumer reads this, so the offset centroid cannot bend the axis.
    expect(cylinder.surface_frame).toEqual({ origin: [5, 5, 0], axis: [0, 0, 1], radius: 2 })
  })

  it('keeps the centroid origin on a flat face, where any point on the plane is one', () => {
    const [, flat] = registeredFaces()
    // upTo, pickTarget and plane.ts read a flat face's origin as a point on its
    // plane, so it stays.
    expect(flat.origin).toEqual([0, 0, 0])
    expect('surface_frame' in flat).toBe(false)
  })
})

describe('classifiersOfQuery', () => {
  it('reads the bare classifier names of an ancestry query', () => {
    expect(classifiersOfQuery(makeAncestryQuery(['@u|e_1', '@ex1', '@cls_xp', '@cls_yn'], 'edge'))).toEqual(['cls_xp', 'cls_yn'])
  })

  it('is [] for an empty, non-ancestry or malformed string, never a throw', () => {
    expect(classifiersOfQuery('')).toEqual([])
    expect(classifiersOfQuery('@ex1/face0')).toEqual([])
    expect(classifiersOfQuery('?zz;@ex1')).toEqual([])
    expect(classifiersOfQuery('?9;@ex1')).toEqual([])
  })
})

describe('clean-prefix restore copies are owned per build', () => {
  // Part shapes are opaque handles to the deps; plain numbers suffice here.
  const shapeOf = (n: number): NonNullable<PartSolid['shape']> => n as unknown as NonNullable<PartSolid['shape']>

  function partSnapshot(fid: string, shapes: number[]): Record<string, PartSolid> {
    const out: Record<string, PartSolid> = {}
    shapes.forEach((s, i) => {
      out[`body_${fid}_${i}`] = {
        id: `body_${fid}_${i}`,
        created_by: fid,
        modified_by: [],
        shape: shapeOf(s),
        sketch_id: '',
        brep_diff: null,
        profile_queries: [],
      }
    })
    return out
  }

  function cpWithParts(fid: string, spec: Record<string, unknown>, shapes: number[]): FeatureCheckpoint {
    return {
      spec,
      result: {},
      repo_snapshot: { elements: {}, ancestral: {}, byUuid: {} },
      body_store_snapshot: partSnapshot(fid, shapes),
      bodies_snapshot: {},
    }
  }

  function makeRestoreTrackingDeps(events: string[]): BuildDeps {
    return makeDeps({
      copyPartShape: (_shape, owner) => {
        events.push(`copy:${owner}`)
        return shapeOf(1000 + events.length)
      },
      retainCheckpointShape: (_h, owner) => {
        events.push(`retain:${owner}`)
        return shapeOf(0)
      },
      releaseCheckpoint: (fid) => events.push(`evict:${fid}`),
      releaseRestoreCopies: () => events.push('releaseRestore'),
    })
  }

  it('tags every copy with RESTORE_OWNER and releases the previous batch before minting new ones', () => {
    const specA = { id: 'a', kind: 'sketch' }
    const specB = { id: 'b', kind: 'extrude', distance: 5 }
    const prev: BuildState = {
      feature_order: ['a', 'b'],
      checkpoints: { a: cpWithParts('a', specA, [1]), b: cpWithParts('b', specB, []) },
    }

    // First incremental build: evict the discarded checkpoint, release the
    // (nonexistent) prior batch, then mint exactly one copy per clean body.
    const events1: string[] = []
    const r2 = build(
      { features: [specA, { ...specB, distance: 7 }] },
      { prevState: prev },
      makeRestoreTrackingDeps(events1),
    )
    expect((r2.result as Record<string, { status?: string }>).b.status).toBe('ok')
    expect(events1.filter((e) => e.startsWith('copy:'))).toEqual([`copy:${RESTORE_OWNER}`])
    expect(events1.indexOf('releaseRestore')).toBeGreaterThanOrEqual(0)
    expect(events1.indexOf('releaseRestore')).toBeLessThan(events1.indexOf(`copy:${RESTORE_OWNER}`))

    // Second incremental build over the new state: the first build's batch is
    // released before the next one is minted. This ordering is the whole leak
    // fix -- an untagged or never-released batch would strand one deep copy
    // per body per edit in the real OCC table.
    const events2: string[] = []
    const r3 = build(
      { features: [specA, { ...specB, distance: 9 }] },
      { prevState: r2._build_state as BuildState },
      makeRestoreTrackingDeps(events2),
    )
    expect((r3.result as Record<string, { status?: string }>).b.status).toBe('ok')
    expect(events2.indexOf('releaseRestore')).toBeLessThan(events2.indexOf(`copy:${RESTORE_OWNER}`))
    expect(events2.filter((e) => e === `copy:${RESTORE_OWNER}`)).toHaveLength(1)
  })

  it('evicts discarded checkpoints and their feature ids before restoring', () => {
    // The eviction loop must free BOTH owner tags of the outgoing generation:
    // the checkpoint retain ('cp:<fid>') and the base body registration
    // (<fid>). The wiring contract is pinned here at the call level.
    const specA = { id: 'a', kind: 'sketch' }
    const specB = { id: 'b', kind: 'extrude' }
    const prev: BuildState = {
      feature_order: ['a', 'b'],
      checkpoints: { a: cpWithParts('a', specA, [1]), b: cpWithParts('b', specB, [2]) },
    }
    const events: string[] = []
    build({ features: [specA, { ...specB, distance: 3 }] }, { prevState: prev }, makeRestoreTrackingDeps(events))
    expect(events).toContain('evict:b')
    expect(events).not.toContain('evict:a')  // clean prefix survives untouched
    expect(events.indexOf('evict:b')).toBeLessThan(events.indexOf(`copy:${RESTORE_OWNER}`))
  })
})
