// Always-on tests for the revolve leaf's OCC-free guard paths (phase 2f). The
// geometry-producing paths are gated in occ/revolveReal.test.ts; here we only
// exercise the validation/error branches of solveRevolve that run before any OCC
// call, so `oc`/`table` are never touched.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { Repository, initGlobalRepo, makeAncestryQuery } from '../../query'
import { solveRevolve, resolveRevolveAxis, revolveProfileSubject } from '../revolve'
import { collectExtrudeLoops } from '../faceProfile'
import { faceLoopsOfFace } from '../../occ/faceLoops'
import type { HandleTable } from '../../occ/handleTable'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { PartSolid } from '../../types3d'

// The mixed-profile refusal needs a profile that resolves to a body face, which
// the OCC-free harness cannot produce (a face only ever comes out of an OCC face
// read). Drive collectExtrudeLoops with a call-through double so the pre-existing
// tests keep the real $sketch path, and override it per-test to hand solveRevolve
// a face+loops profile.
vi.mock('../faceProfile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../faceProfile')>()
  return { ...actual, collectExtrudeLoops: vi.fn(actual.collectExtrudeLoops) }
})

// The picked-face crossing guard reads its wire through this reader; the
// OCC-free harness supplies a square in the face plane instead of a real wire.
vi.mock('../../occ/faceLoops', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../occ/faceLoops')>()
  return { ...actual, faceLoopsOfFace: vi.fn(actual.faceLoopsOfFace) }
})

const oc = null as unknown as OccModule
const scope = null as never
const table = null as unknown as HandleTable

const plane = { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1] }

afterEach(() => {
  vi.mocked(collectExtrudeLoops).mockRestore()
  vi.mocked(faceLoopsOfFace).mockRestore()
})

describe('solveRevolve guard paths', () => {
  it('requires at least one profile reference', () => {
    const repo = new Repository()
    expect(() =>
      solveRevolve(oc, scope, table, { id: 'f1', revolve: {} }, repo, {}),
    ).toThrow(/at least one profile reference/)
  })

  it('surfaces an unresolved sketch ref as the collected profile error', () => {
    const repo = new Repository()
    const partStore: Record<string, PartSolid> = {}
    expect(() =>
      solveRevolve(
        oc,
        scope,
        table,
        { id: 'f1', revolve: { sketch: '$missing', angle: 90 } },
        repo,
        partStore,
      ),
    ).toThrow(/profile's sketch was not found/)
  })

  it('reads sketch/angle from the nested revolve sub-dict and fails on the no-profile branch', () => {
    const repo = new Repository()
    repo.register('_pt_sk', { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1] })
    repo.register('_topo_sk', { surfaces: [] })
    const result = solveRevolve(
      oc,
      scope,
      table,
      { id: 'f1', revolve: { sketch: '$sk', angle: 90 } },
      repo,
      {},
    )
    // A part-less revolve is surfaced as a failure, not a silent ok.
    expect(result.status).toBe('error')
    expect(result.exception).toMatch(/no closed profile/)
    expect(result.mesh_warning).toMatch(/no closed profile/)
  })

  it('rejects a NaN angle the same way as a zero-string angle', () => {
    // 'not-a-number' is truthy, so it survives the default-chain and
    // Number() coerces it to NaN, which `=== 0` alone would miss.
    const repo = new Repository()
    expect(() =>
      solveRevolve(oc, scope, table, { id: 'f1', revolve: { sketch: '$sk', angle: 'not-a-number' } }, repo, {}),
    ).toThrow(/angle must be non-zero/)
  })

  it('rejects an explicit zero angle instead of coercing a full turn', () => {
    // The non-zero guard below is the validation intent: a zero sweep is a
    // user mistake, not a silent request for 360 degrees. The old `||` chain
    // swallowed falsy 0 into the default before that guard could fire.
    const repo = new Repository()
    expect(() =>
      solveRevolve(oc, scope, table, { id: 'f1', revolve: { sketch: '$sk', angle: 0 } }, repo, {}),
    ).toThrow(/angle must be non-zero/)
  })

  it('refuses a profile mixing a picked body face with sketch loops', () => {
    // Both a face ref and a loop ref resolved; only one branch below can consume
    // them, so the mixed pick must be refused by name instead of silently
    // dropping the faces (which would leave profile_queries naming geometry the
    // body does not contain).
    const repo = new Repository()
    vi.mocked(collectExtrudeLoops).mockImplementation((_oc, _scope, _table, sketchRef) => {
      if (sketchRef === '@b1/face/0') {
        return { loops: [], plane, sketchId: 'skA', face: {} as OccShape }
      }
      return { loops: [[{ entity_id: 'e1' }]], plane, sketchId: 'skB', face: null }
    })
    expect(() =>
      solveRevolve(
        oc,
        scope,
        table,
        { id: 'f1', revolve: { sketch: ['@b1/face/0', '$sk'], angle: 90 } },
        repo,
        {},
      ),
    ).toThrow(/mixing picked faces\/edges with sketch areas/)
  })

  it('refuses a mixed document from its refs before any profile is resolved', () => {
    const repo = new Repository()
    vi.mocked(collectExtrudeLoops).mockImplementation(() => ({
      loops: [[{ entity_id: 'e1' }]], plane, sketchId: 'sk', face: null,
    }))
    expect(() =>
      solveRevolve(
        oc,
        scope,
        table,
        { id: 'f1', revolve: { sketch: ['@b1/face/0', '$sk'], angle: 90 } },
        repo,
        {},
      ),
    ).toThrow(/mixing picked faces\/edges with sketch areas/)
    expect(collectExtrudeLoops).not.toHaveBeenCalled()
  })

  it('refuses a picked face whose axis crosses its interior', () => {
    // A picked face carries its own frame, but an axis through its material is
    // the same self-intersecting revolve a sketch profile's crossing axis is.
    // The message names the picked face and never its query or body id.
    const repo = initGlobalRepo()
    vi.mocked(collectExtrudeLoops).mockImplementation(() => ({
      loops: [], plane: null as never, sketchId: 'skA', face: {} as OccShape,
    }))
    vi.mocked(faceLoopsOfFace).mockImplementation(() => ({
      loops: [[
        { kind: 'line', start: [-2, -2], end: [2, -2] },
        { kind: 'line', start: [2, -2], end: [2, 2] },
        { kind: 'line', start: [2, 2], end: [-2, 2] },
        { kind: 'line', start: [-2, 2], end: [-2, -2] },
      ]],
      plane: {
        origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1],
      },
      face: {} as OccShape,
    }))
    expect(() =>
      solveRevolve(
        oc,
        scope,
        table,
        {
          id: 'f1',
          revolve: { sketch: ['@b1/face/0'], angle: 90, axis: '@builtin_plane_front' },
        },
        repo,
        {},
      ),
    ).toThrow(/the axis crosses the picked face/)
  })

  it('refuses a profile spanning two different sketch planes', () => {
    // Two sketches on different planes: every loop is lifted through the FIRST
    // sketch's frame, so the second profile would silently build in the wrong
    // place and orientation. The refusal compares planes, not sketch ids -- two
    // sketches on one datum plane stay a legitimate multi-sketch profile.
    const repo = new Repository()
    const top = { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 0, -1], normal: [0, 1, 0] }
    vi.mocked(collectExtrudeLoops).mockImplementation((_oc, _scope, _table, sketchRef) => {
      if (sketchRef === '$skB') {
        return { loops: [[{ entity_id: 'e1' }]], plane: top, sketchId: 'skB', face: null }
      }
      return { loops: [[{ entity_id: 'e0' }]], plane, sketchId: 'skA', face: null }
    })
    expect(() =>
      solveRevolve(
        oc,
        scope,
        table,
        { id: 'f1', revolve: { sketch: ['$skA', '$skB'], angle: 90 } },
        repo,
        {},
      ),
    ).toThrow(/spans two different sketch planes/)
  })
})

// Fail-loud guards for the revolve axis resolver. The bug report
// `revolve_bug_20260707_151218.md` surfaces a stale `axis` query (the body
// rebuilt under new ancestry tokens at the same physical edge); the registry
// returns null, the resolver silently kept the default [0,0,0]/[0,0,1] axis, and
// the revolve produced a wrong (squished) solid at the world-origin axis. A
// thrown error surfaces the revolve as red so the user re-picks the axis
// instead of getting a fail-wrong result. Mirrors transformMirror's
// `rotation_axis not found` guard.
describe('revolve Pappus refusal subject', () => {
  it('names a sketch by its label', () => {
    expect(
      revolveProfileSubject('', 'sk1', { sk1: { id: 'sk1', kind: 'sketch', label: 'Horn' } }),
    ).toBe("profile area sketch 'Horn'")
  })

  it('names a picked face by its label, never its uuid query', () => {
    const faceQuery = makeAncestryQuery(['@GcZXsf7ReRQXx5IECkfaBQks'], 'flatface')
    const subject = revolveProfileSubject(faceQuery, '', {
      GcZXsf7ReRQXx5IECkfaBQks: { id: 'GcZXsf7ReRQXx5IECkfaBQks', kind: 'revolve', label: 'revolve 2' },
    })
    expect(subject).toBe('Face of revolve 2')
    expect(subject).not.toMatch(/u_|@|\?/)
  })

  it('falls back to the plain noun for an unnameable face pick', () => {
    expect(revolveProfileSubject('@body_ex1/face/3', '', {})).toBe('the picked face')
  })
})

describe('resolveRevolveAxis fail-loud guards', () => {
  it('throws when no axis is picked', () => {
    // The silent [0,0,0]/[0,0,1] fallback revolved about world Z whenever the
    // user never picked an axis -- a wrong solid that looked plausible.
    const repo = new Repository()
    expect(() => resolveRevolveAxis({}, repo, {})).toThrow(/axis is required/)
  })

  it('ignores a stored axis_origin/axis_direction: the pick is the only axis input', () => {
    // The stored vectors were a back-compat way to revolve without a pick; a
    // doc that still carries them and no pick must fail like any axis-less one.
    const repo = new Repository()
    expect(() =>
      resolveRevolveAxis({ axis_origin: [0, 0, 0], axis_direction: [0, 1, 0] }, repo, {}),
    ).toThrow(/axis is required/)
  })

  it('treats an empty axis query as no axis at all', () => {
    const repo = new Repository()
    expect(() => resolveRevolveAxis({ axis: '' }, repo, {})).toThrow(/axis is required/)
  })

  it('throws naming the pick when the axis query does not resolve (stale pick)', () => {
    const repo = new Repository()
    expect(() =>
      resolveRevolveAxis({ axis: '@missing' }, repo, {}),
    ).toThrow(/axis pick "@missing" yields no usable axis/)
  })

  it('throws naming the pick when the resolved payload has an unrecognised shape', () => {
    const repo = new Repository()
    repo.register('weird', { type: 'flatface', body_id: 'b1' })
    expect(() =>
      resolveRevolveAxis({ axis: '@weird' }, repo, {}),
    ).toThrow(/axis pick "@weird" yields no usable axis/)
  })

  it('throws naming the pick on a degenerate line edge (start == end)', () => {
    const repo = new Repository()
    repo.register('degenerate', {
      type: 'straightedge',
      start: [1, 2, 3],
      end: [1, 2, 3],
    })
    expect(() =>
      resolveRevolveAxis({ axis: '@degenerate' }, repo, {}),
    ).toThrow(/axis pick "@degenerate" yields no usable axis/)
  })

  it('throws naming the pick on a zero-length circle axis (no plane normal)', () => {
    const repo = new Repository()
    repo.register('flatcircle', {
      type: 'edge',
      center: [0, 0, 0],
      axis: [0, 0, 0],
    })
    expect(() =>
      resolveRevolveAxis({ axis: '@flatcircle' }, repo, {}),
    ).toThrow(/axis pick "@flatcircle" yields no usable axis/)
  })

  it('throws naming the pick when a sketch-line axis has no registered sketch plane', () => {
    // The shared resolver yields null when the owning sketch (and its _pt_<id>
    // plane) was removed; the revolve names the pick and the missing plane
    // rather than falling back to a default axis.
    const repo = new Repository()
    repo.register('sk_line', {
      type: 'straightedge',
      kind: 'line',
      external_params: [0, 0, 1, 1],
      sketch_id: 'deleted_sketch',
    })
    expect(() =>
      resolveRevolveAxis({ axis: '@sk_line' }, repo, {}),
    ).toThrow(/axis pick "@sk_line" yields no usable axis.*missing sketch plane/)
  })

  it('throws naming the pick on a cylinder face without a surface_frame', () => {
    // The older hand-built cylinder payload has a bare axis and centroid, but
    // no analytic frame, so the shared resolver refuses rather than guess an
    // origin from the off-axis centroid.
    const repo = new Repository()
    repo.register('bare_cyl', {
      type: 'cylinderface',
      axis: [0, 0, 1],
      centroid: [9, 9, 0],
      normal: [1, 0, 0],
    })
    expect(() =>
      resolveRevolveAxis({ axis: '@bare_cyl' }, repo, {}),
    ).toThrow(/axis pick "@bare_cyl" yields no usable axis.*surface_frame/)
  })

  it('applies the line edge direction when the payload carries start/end', () => {
    const repo = new Repository()
    repo.register('edge', {
      type: 'straightedge',
      start: [1, 2, 3],
      end: [1, 2, 8],
    })
    const [origin, direction] = resolveRevolveAxis({ axis: '@edge' }, repo, {})
    expect(origin).toEqual([1, 2, 3])
    expect(direction).toEqual([0, 0, 1])
  })

  it('keeps the picked edge orientation instead of flipping it toward world +Z', () => {
    // The old resolver flipped every pick to agree with a [0,0,1] default
    // reference; with no stored direction left, the pick's own sense stands.
    const repo = new Repository()
    repo.register('edge', {
      type: 'straightedge',
      start: [1, 2, 8],
      end: [1, 2, 3],
    })
    const [origin, direction] = resolveRevolveAxis({ axis: '@edge' }, repo, {})
    expect(origin).toEqual([1, 2, 8])
    expect(direction).toEqual([0, 0, -1])
  })

  it('takes a circular edge axis from its center and plane normal', () => {
    const repo = new Repository()
    repo.register('arc', { type: 'edge', center: [5, 5, 5], axis: [0, 0, -2] })
    const [origin, direction] = resolveRevolveAxis({ axis: '@arc' }, repo, {})
    expect(origin).toEqual([5, 5, 5])
    expect(direction).toEqual([0, 0, -1])
  })

  it('lifts a sketch-line axis through its registered sketch plane', () => {
    const repo = new Repository()
    repo.register('sk_line', {
      type: 'straightedge',
      kind: 'line',
      external_params: [0, 0, 2, 0],
      sketch_id: 'sk',
    })
    repo.register('_pt_sk', { origin: [10, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1] })
    const [origin, direction] = resolveRevolveAxis({ axis: '@sk_line' }, repo, {})
    expect(origin).toEqual([10, 0, 0])
    expect(direction).toEqual([1, 0, 0])
  })

  it('takes a sketch circle axis from its center and sketch plane normal', () => {
    const repo = new Repository()
    repo.register('sk_circle', {
      kind: 'circle',
      external_params: [2, 3, 5],
      sketch_id: 'sk',
    })
    repo.register('_pt_sk', { origin: [10, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, -2] })
    const [origin, direction] = resolveRevolveAxis({ axis: '@sk_circle' }, repo, {})
    expect(origin).toEqual([12, 3, 0])
    expect(direction).toEqual([0, 0, -1])
  })

  it('takes a cylinder face axis from its surface frame, not its centroid', () => {
    const repo = new Repository()
    repo.register('cyl', {
      type: 'cylinderface',
      axis: [1, 0, 0],
      centroid: [9, 9, 0],
      normal: [1, 0, 0],
      surface_frame: { origin: [1, 2, 3], axis: [0, 0, 2], radius: 4 },
    })
    const [origin, direction] = resolveRevolveAxis({ axis: '@cyl' }, repo, {})
    expect(origin).toEqual([1, 2, 3])
    expect(direction).toEqual([0, 0, 1])
  })
})

describe('resolveRevolveAxis plane picks', () => {
  it('reads a builtin plane as its normal through the origin', () => {
    const repo = initGlobalRepo()
    expect(resolveRevolveAxis({ axis: '@builtin_plane_top' }, repo, {})).toEqual([[0, 0, 0], [0, 1, 0]])
    expect(resolveRevolveAxis({ axis: '@builtin_plane_front' }, repo, {})).toEqual([[0, 0, 0], [0, 0, 1]])
  })

  it('reads the bare Front/Top/Right names through the same spelling path', () => {
    const repo = initGlobalRepo()
    expect(resolveRevolveAxis({ axis: 'Top' }, repo, {})).toEqual([[0, 0, 0], [0, 1, 0]])
    expect(resolveRevolveAxis({ axis: 'Right' }, repo, {})).toEqual([[0, 0, 0], [1, 0, 0]])
  })

  it('reads a datum plane as its own normal through its own origin', () => {
    const repo = initGlobalRepo()
    repo.register('pl1', {
      type: 'plane', origin: [0, 0, 10], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1],
    })
    expect(resolveRevolveAxis({ axis: '@pl1' }, repo, {})).toEqual([[0, 0, 10], [0, 0, 1]])
  })

  it('names the accepted kinds in the missing-axis refusal', () => {
    expect(() => resolveRevolveAxis({}, new Repository(), {})).toThrow(
      /pick a straight or circular edge, a sketch line or circle\/arc, a cylinder face, or a plane \(Front\/Top\/Right\)/,
    )
  })

  it('names the pick in a zero-normal plane refusal', () => {
    const repo = new Repository()
    repo.register('pl1', {
      type: 'plane', origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 0],
    })
    expect(() => resolveRevolveAxis({ axis: '@pl1' }, repo, {})).toThrow(
      /axis pick "@pl1" yields no usable axis.*zero plane normal/,
    )
  })
})
