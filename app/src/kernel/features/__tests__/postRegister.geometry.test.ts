// Hand-written coverage for postRegister's OCC-free helpers that the
// fixture-driven parity gate does not reach: resolveSketchPlane's ancestry and
// registry resolution and its refusals, the rich-dict branch of
// registerSolvedGeometrySlash, and enrichSketchEntity's unknown-kind fallback.

import { describe, it, expect } from 'vitest'
import { initGlobalRepo, Repository, makeAncestryQuery, canonical } from '../../query'
import { postRegister, resolveSketchPlane, enrichSketchEntity } from '../postRegister'

describe('resolveSketchPlane', () => {
  const front = { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1] }

  it('refuses a missing or empty query instead of defaulting to Front', () => {
    for (const query of [null, undefined, '', '   ']) {
      expect(() => resolveSketchPlane(query, initGlobalRepo())).toThrow('a sketch has no plane')
    }
  })

  it('resolves a builtin plane by token and by bare name', () => {
    const repo = initGlobalRepo()
    expect(resolveSketchPlane('@builtin_plane_top', repo).normal).toEqual([0, 1, 0])
    expect(resolveSketchPlane('Top', repo).normal).toEqual([0, 1, 0])
  })

  it('resolves a plane feature registered as _pt_<id>', () => {
    const repo = new Repository()
    repo.elements.set('_pt_pl1', { ...front, origin: [0, 0, 7] })
    expect(resolveSketchPlane('@pl1', repo).origin).toEqual([0, 0, 7])
  })

  it('resolves a plane registered under its bare id', () => {
    const repo = new Repository()
    repo.register('pl2', { ...front, origin: [0, 0, 3] })
    expect(resolveSketchPlane('pl2', repo).origin).toEqual([0, 0, 3])
  })

  it('resolves an ancestry query through the repository', () => {
    const repo = new Repository()
    const face = { origin: [1, 2, 3], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1], type: 'flatface' }
    repo.registerAncestor(['@sk1/f1'], face)
    const q = makeAncestryQuery(['@sk1/f1'], 'flatface')
    expect(resolveSketchPlane(q, repo).origin).toEqual([1, 2, 3])
  })

  it('refuses an unknown plane name instead of drawing on the front plane', () => {
    // The old fallback put geometry the author never placed on Front. A plane
    // id that names nothing is an authoring mistake, so the sketch must fail.
    const repo = new Repository()
    expect(() => resolveSketchPlane('@nope', repo)).toThrow(
      'a plane pick did not resolve; use a builtin plane, a plane feature defined before this sketch, or a face query',
    )
  })

  it('refuses an unresolved face query and names it', () => {
    const repo = new Repository()
    const query = makeAncestryQuery(['@nope'], 'flatface')
    expect(() => resolveSketchPlane(query, repo)).toThrow(
      'the plane pick no longer resolves; the face it named is gone. Pick the plane again',
    )
  })

  it('names a plane feature defined after the sketch and says how to fix it', () => {
    const repo = new Repository()
    const features = {
      sk1: { id: 'sk1', kind: 'sketch', plane: '@pl1' },
      pl1: { id: 'pl1', kind: 'plane' },
    }
    expect(() => resolveSketchPlane('@pl1', repo, { sketchId: 'sk1', featuresById: features })).toThrow(
      'plane 1 is defined after sketch 1; move it up with `reorder_features` (before this row)',
    )
  })

  it('does not blame ordering for a plane feature that is before the sketch', () => {
    // An earlier plane that failed or is suppressed registers no frame; the
    // reorder advice would be wrong, so say what actually happened.
    const repo = new Repository()
    const features = {
      pl1: { id: 'pl1', kind: 'plane' },
      sk1: { id: 'sk1', kind: 'sketch', plane: '@pl1' },
    }
    expect(() => resolveSketchPlane('@pl1', repo, { sketchId: 'sk1', featuresById: features })).toThrow(
      'plane 1 comes before this sketch but reported no frame (is it suppressed or failed?)',
    )
  })

  it('derives face axes from the normal by the world-up rule', () => {
    // A face sketch takes x/y from the face normal, not from stored payload
    // axes, so a +Z face reads with +Y up like the builtin Front plane.
    const repo = new Repository()
    repo.registerAncestor(['@sk1/f1'], { type: 'flatface', origin: [1, 2, 3], normal: [0, 0, 1] })
    const plane = resolveSketchPlane(makeAncestryQuery(['@sk1/f1'], 'flatface'), repo)
    expect(plane.x_axis).toEqual([1, 0, 0])
    expect(plane.y_axis).toEqual([0, 1, 0])
  })

  it('keeps the old normal axes for a legacy-stamped body face sketch', () => {
    // Body face payloads now carry world-up axes; the legacy stamp restores
    // the old normalToFrame axes so a saved face sketch keeps its world pose.
    const repo = new Repository()
    repo.registerAncestor(['@sk1/f1'], {
      type: 'flatface', origin: [1, 2, 3], normal: [0, 0, 1],
      body_id: 'b1', face_index: 0, x_axis: [1, 0, 0], y_axis: [0, 1, 0],
    })
    const plane = resolveSketchPlane(
      makeAncestryQuery(['@sk1/f1'], 'flatface'),
      repo,
      { frameRule: 'legacy' },
    )
    expect(plane.x_axis).toEqual([0, 1, 0])
    expect(plane.y_axis).toEqual([-1, 0, 0])
  })

  it('keeps stored axes for a legacy-stamped sketch-surface face record', () => {
    const repo = new Repository()
    repo.registerAncestor(['@sk1/f1'], {
      type: 'flatface', origin: [1, 2, 3], normal: [0, 0, 1],
      sketch_id: 'sk0', x_axis: [0, 1, 0], y_axis: [-1, 0, 0],
    })
    const query = makeAncestryQuery(['@sk1/f1'], 'flatface')
    const current = resolveSketchPlane(query, repo)
    expect(current.x_axis).toEqual([1, 0, 0])
    expect(current.y_axis).toEqual([0, 1, 0])
    const legacy = resolveSketchPlane(query, repo, { frameRule: 'legacy' })
    expect(legacy.x_axis).toEqual([0, 1, 0])
    expect(legacy.y_axis).toEqual([-1, 0, 0])
  })

  it('reads the world-up frame a legacy plane feature stores for a new sketch', () => {
    const repo = new Repository()
    repo.register('pl1', {
      type: 'plane', origin: [4, 5, 6], normal: [1, 0, 0],
      x_axis: [0, -1, 0], y_axis: [0, 0, -1],
      world_up_frame: { origin: [4, 5, 6], normal: [1, 0, 0], x_axis: [0, 0, -1], y_axis: [0, 1, 0] },
    })
    const current = resolveSketchPlane('@pl1', repo)
    expect(current.x_axis).toEqual([0, 0, -1])
    expect(current.y_axis).toEqual([0, 1, 0])
    const legacy = resolveSketchPlane('@pl1', repo, { frameRule: 'legacy' })
    expect(legacy.x_axis).toEqual([0, -1, 0])
    expect(legacy.y_axis).toEqual([0, 0, -1])
  })

  it('returns the legacy frame a plane feature recorded for a legacy sketch', () => {
    const repo = new Repository()
    repo.register('pl1', {
      type: 'plane', origin: [4, 5, 6], normal: [1, 0, 0],
      x_axis: [0, 0, -1], y_axis: [0, 1, 0],
      legacy_frame: { origin: [4, 5, 6], normal: [1, 0, 0], x_axis: [0, -1, 0], y_axis: [0, 0, -1] },
    })
    const current = resolveSketchPlane('@pl1', repo)
    expect(current.x_axis).toEqual([0, 0, -1])
    const legacy = resolveSketchPlane('@pl1', repo, { frameRule: 'legacy' })
    expect(legacy.x_axis).toEqual([0, -1, 0])
    expect(legacy.y_axis).toEqual([0, 0, -1])
  })
})

describe('registerSolvedGeometrySlash rich dicts', () => {
  it('lowers circle/arc/point rich geometry into flat params and slash points', () => {
    const repo = initGlobalRepo()
    const feature = {
      id: 'f1',
      entities: [
        { id: 'c1', kind: 'circle' },
        { id: 'a1', kind: 'arc' },
        { id: 'p1', kind: 'point' },
      ],
    }
    const geometry = {
      c1: { center: [1, 2], radius: 3 },
      a1: { center: [0, 0], radius: 5, angle_start: 0, angle_end: 90 },
      p1: { xy: [4, 5] },
    }
    postRegister(repo, 'f1', feature, { status: 'ok', geometry })

    expect(repo.elements.get('f1/c1')).toEqual({ external_params: [1, 2, 3], kind: 'circle', sketch_id: 'f1' })
    expect(repo.elements.get('f1/c1/center')).toEqual({ external_xy: [1, 2], sketch_id: 'f1' })

    expect(repo.elements.get('f1/a1')).toEqual({ external_params: [0, 0, 5, 0, 90], kind: 'arc', sketch_id: 'f1' })
    const arcStart = repo.elements.get('f1/a1/start') as { external_xy: number[] }
    expect(arcStart.external_xy[0]).toBeCloseTo(5)
    expect(arcStart.external_xy[1]).toBeCloseTo(0)
    const arcEnd = repo.elements.get('f1/a1/end') as { external_xy: number[] }
    expect(arcEnd.external_xy[0]).toBeCloseTo(0)
    expect(arcEnd.external_xy[1]).toBeCloseTo(5)
    expect(repo.elements.get('f1/a1/center')).toEqual({ external_xy: [0, 0], sketch_id: 'f1' })

    expect(repo.elements.get('f1/p1')).toEqual({ external_params: [4, 5], kind: 'point', sketch_id: 'f1' })
    expect(repo.elements.get('f1/p1/xy')).toEqual({ external_xy: [4, 5], sketch_id: 'f1' })
  })

  it('skips geometry keyed to an entity the feature does not list', () => {
    // A stale solver output can carry an entity id the current feature no
    // longer declares; registering it would leave a ghost slash path that
    // downstream picks resolve against.
    const repo = initGlobalRepo()
    postRegister(repo, 'f1', { id: 'f1', entities: [{ id: 'c0', kind: 'circle' }] }, {
      status: 'ok',
      geometry: {
        c0: { center: [1, 2], radius: 3 },
        ghost: { center: [4, 5], radius: 6 },
      },
    })
    expect(repo.elements.has('f1/c0')).toBe(true)
    expect(repo.elements.has('f1/ghost')).toBe(false)
  })

  it('skips a rich geometry kind it has no slash form for', () => {
    // A spline has no entity-level slash params form here; it must not be
    // registered as an empty/garbage element.
    const repo = initGlobalRepo()
    postRegister(repo, 'f1', { id: 'f1', entities: [{ id: 'x1', kind: 'spline' }] }, {
      status: 'ok',
      geometry: { x1: { start: [0, 0], end: [1, 1] } },
    })
    expect(repo.elements.has('f1/x1')).toBe(false)
  })
})

describe('enrichSketchEntity', () => {
  it('returns an empty dict for a kind it does not know', () => {
    expect(enrichSketchEntity('bogus', [1, 2, 3])).toEqual({})
  })
})

describe('topology ancestral dedup', () => {
  it('registers one ancestral element for two identical surfaces in one solve', () => {
    // The area builder can emit the same surface twice; re-registering the
    // identical payload would churn element ids for no change. The dedup keeps
    // exactly one element under the shared ancestry key.
    const repo = initGlobalRepo()
    const surface = { query: makeAncestryQuery(['@sk1/a'], 'flatface'), boundary: [] }
    postRegister(repo, 'sk1', { id: 'sk1', entities: [] }, {
      status: 'ok',
      plane_transform: { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], origin: [0, 0, 0] },
      topology: { surfaces: [surface, surface], edges: [], vertices: {} },
    })

    const entry = repo.ancestral.get(canonical(['@sk1/a']))
    expect(entry).toBeDefined()
    expect(entry!.eids).toHaveLength(1)
  })
})
