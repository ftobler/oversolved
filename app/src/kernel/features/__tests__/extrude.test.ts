// Always-on tests for the extrude leaf's OCC-free guard paths (phase 2f). The
// geometry-producing paths are gated in occ/prismLineageReal.test.ts; here we
// only exercise the validation/error branches of solveExtrude that run before
// any OCC call, so `oc`/`table` are never touched.

import { describe, it, expect, vi, afterEach } from 'vitest'
import { Repository } from '../../query'
import { solveExtrude } from '../extrude'
import { collectExtrudeLoops } from '../faceProfile'
import { faceNormal, faceCentroid } from '../../occ/primitives'
import { DisposeScope } from '../../occ/disposeScope'
import type { HandleTable } from '../../occ/handleTable'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { PartSolid } from '../../types3d'

// The mixed-profile and non-coplanar refusals need a profile that resolves to a
// body face, which the OCC-free harness cannot produce (a face only ever comes
// out of an OCC face read). Drive collectExtrudeLoops with a call-through double
// so the pre-existing tests keep the real $sketch path, and override it per-test
// to hand solveExtrude a face+loops or a multi-face profile.
vi.mock('../faceProfile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../faceProfile')>()
  return { ...actual, collectExtrudeLoops: vi.fn(actual.collectExtrudeLoops) }
})
// The coplanar guard reads face normals and centroids; the OCC-free harness has
// no oc, so the read is stubbed for the one test that reaches it.
vi.mock('../../occ/primitives', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../occ/primitives')>()
  return { ...actual, faceNormal: vi.fn(), faceCentroid: vi.fn() }
})

const oc = null as unknown as OccModule
const scope = null as never
const table = null as unknown as HandleTable

const plane = { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1] }

afterEach(() => {
  vi.mocked(collectExtrudeLoops).mockRestore()
  vi.mocked(faceNormal).mockReset()
  vi.mocked(faceCentroid).mockReset()
})

describe('solveExtrude guard paths', () => {
  it('requires at least one profile reference', () => {
    const repo = new Repository()
    expect(() =>
      solveExtrude(oc, scope, table, { id: 'f1', extrude: {} }, repo, {}),
    ).toThrow(/at least one profile reference/)
  })

  it('rejects a NaN distance the same way as a zero distance', () => {
    // 'not-a-number' is truthy, so it survives the default-chain and
    // Number() coerces it to NaN, which `=== 0` alone would miss.
    const repo = new Repository()
    expect(() =>
      solveExtrude(oc, scope, table, { id: 'f1', extrude: { distance: 'not-a-number' } }, repo, {}),
    ).toThrow(/distance must be non-zero/)
  })

  it('rejects an explicit zero distance instead of coercing the default', () => {
    // 0 is falsy, so the old `||` chain swallowed it into the 1.0 default and
    // the extrude silently succeeded at the wrong depth. Nullish coalescing
    // keeps the explicit zero, which lands on the non-zero validation throw.
    const repo = new Repository()
    expect(() =>
      solveExtrude(oc, scope, table, { id: 'f1', extrude: { distance: 0 } }, repo, {}),
    ).toThrow(/distance must be non-zero/)
  })

  it('rejects an explicit zero depth alias the same way', () => {
    const repo = new Repository()
    expect(() =>
      solveExtrude(oc, scope, table, { id: 'f1', extrude: { depth: 0 } }, repo, {}),
    ).toThrow(/distance must be non-zero/)
  })

  it('keeps the non-zero distance rule for an up_to with a target and for up_to_next', () => {
    // An up_to that cannot be honoured never reads the field: it soft fails and
    // builds nothing, so the rule is checked once a stop exists. up_to_next
    // sizes itself from the first body it meets and never reads the field
    // either, but the document format still requires a distance outside
    // through_all, so a zero is refused for both.
    vi.mocked(collectExtrudeLoops).mockReturnValue({
      loops: [[{ entity_id: 'e1' }]], plane, sketchId: 'sk1', face: null,
      profileSurfaces: [], builtSurfaces: [], loopDiags: [],
    } as never)
    const repo = new Repository()
    repo.register('q', { type: 'flatface', origin: [0, 0, 4], normal: [0, 0, 1] })
    expect(() =>
      solveExtrude(
        oc, scope, table,
        { id: 'f1', extrude: { sketch: '$sk', distance: 0, termination: 'up_to', up_to: '@q' } },
        repo, {},
      ),
    ).toThrow(/distance must be non-zero/)
    expect(() =>
      solveExtrude(
        oc, scope, table,
        { id: 'f1', extrude: { sketch: '$sk', distance: 0, termination: 'up_to_next' } },
        repo, {},
      ),
    ).toThrow(/distance must be non-zero/)
  })

  it('does not validate distance on a through_all solve', () => {
    // A through_all cut is sized from the bodies and stores no distance, so a
    // stale zero on an old document must not reach the blind refusal. The
    // repository keys a sketch's plane and topology as `_pt_<id>`/`_topo_<id>`,
    // so `$sk` resolves through these two and reaches the no-profile verdict.
    const repo = new Repository()
    repo.register('_pt_sk', { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1] })
    repo.register('_topo_sk', { surfaces: [] })
    const result = solveExtrude(
      oc, scope, table,
      { id: 'f1', extrude: { sketch: '$sk', distance: 0, termination: 'through_all', operation: 'cut' } },
      repo, {},
    )
    expect(result.status).toBe('error')
    expect(result.exception).toMatch(/no closed profile/)
    // A stale field is ignored without a warning: no document can author it
    // now, so a warning would point at something nobody can see or clear.
    expect(result.solver_warning).toBeUndefined()
  })

  it('surfaces an unresolved sketch ref as the collected profile error', () => {
    const repo = new Repository()
    const partStore: Record<string, PartSolid> = {}
    expect(() =>
      solveExtrude(
        oc,
        scope,
        table,
        { id: 'f1', extrude: { sketch: '$missing', distance: 5 } },
        repo,
        partStore,
      ),
    ).toThrow(/profile's sketch was not found/)
  })

  it('reads sketch/distance from the nested extrude sub-dict', () => {
    // An empty topology resolves to no loops; collectExtrudeLoops still succeeds
    // (registers the top face), so we reach the "no closed profile" branch --
    // proving the sub-dict merge + $sketch path ran. A part-less extrude is now
    // surfaced as a failure (status error), not a silent ok.
    const repo = new Repository()
    repo.register('_pt_sk', { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1] })
    repo.register('_topo_sk', { surfaces: [] })
    const result = solveExtrude(
      oc,
      scope,
      table,
      { id: 'f1', extrude: { sketch: '$sk', distance: 3 } },
      repo,
      {},
    )
    expect(result.status).toBe('error')
    expect(result.exception).toMatch(/no closed profile/)
    expect(result.mesh_warning).toMatch(/no closed profile/)
  })

  it('names the curves an unclear area lost instead of the anonymous no-profile failure', () => {
    const repo = new Repository()
    repo.register('_pt_sk', { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1] })
    repo.register('_topo_sk', {
      surfaces: [],
      edges: [],
      unclear_areas: [{ entities: ['id_ln_0001', 'id_arc_0002'], at: [1.25, 2.5] }],
    })
    const featuresById = {
      sk: {
        id: 'sk', kind: 'sketch', label: 'Sketch',
        entities: [{ id: 'id_ln_0001', kind: 'line' }, { id: 'id_arc_0002', kind: 'arc' }],
        constraints: [],
      },
    }
    const result = solveExtrude(
      oc,
      scope,
      table,
      { id: 'f1', extrude: { sketch: '$sk', distance: 3 } },
      repo,
      {},
      featuresById,
    )
    expect(result.status).toBe('error')
    expect(result.exception).toContain(
      'line 1 and arc 1 run too close together near (1.25, 2.5) to tell which area lies between them',
    )
    expect(result.exception).not.toContain('id_ln_0001')
    expect(result.exception).not.toContain('id_arc_0002')
  })

  it('does not read a face normal on a sketch-profile solve', () => {
    // L2 fence: profileNormal is a lazy memo, and the three sites that read it
    // are all inside face-profile guards. An eager hoist would index cqFaces[0]
    // on this empty profile and throw before the "no closed profile" return.
    const repo = new Repository()
    repo.register('_pt_sk', { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1] })
    repo.register('_topo_sk', { surfaces: [] })
    const result = solveExtrude(
      oc,
      scope,
      table,
      { id: 'f1', extrude: { sketch: '$sk', distance: 3 } },
      repo,
      {},
    )
    expect(result.status).toBe('error')
    expect(result.exception).toMatch(/no closed profile/)
    expect(vi.mocked(faceNormal)).not.toHaveBeenCalled()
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
      solveExtrude(
        oc,
        scope,
        table,
        { id: 'f1', extrude: { sketch: ['@b1/face/0', '$sk'], distance: 3 } },
        repo,
        {},
      ),
    ).toThrow(/mixing picked faces\/edges with sketch areas/)
  })

  it('refuses a mixed document from its refs before any profile is resolved', () => {
    // A hand-written or old document never went through the pick gate. The
    // shared classifier still refuses the mix even when resolution would not
    // have produced both a face and a loop.
    const repo = new Repository()
    vi.mocked(collectExtrudeLoops).mockImplementation(() => ({
      loops: [[{ entity_id: 'e1' }]], plane, sketchId: 'sk', face: null,
    }))
    expect(() =>
      solveExtrude(
        oc,
        scope,
        table,
        { id: 'f1', extrude: { sketch: ['?9;@ex1face0:flatface', '$sk'], distance: 3 } },
        repo,
        {},
      ),
    ).toThrow(/mixing picked faces\/edges with sketch areas/)
    expect(collectExtrudeLoops).not.toHaveBeenCalled()
  })

  it('refuses a multi-face pick whose faces are not coplanar', () => {
    // Two picked faces on different planes: the prisms below are all swept along
    // face 0's normal, so the second face would grow out of its own plane.
    const repo = new Repository()
    vi.mocked(collectExtrudeLoops).mockImplementation((_oc, _scope, _table, sketchRef) => {
      return { loops: [], plane, sketchId: 'sk' + sketchRef, face: { face: sketchRef } as unknown as OccShape }
    })
    vi.mocked(faceNormal).mockReturnValueOnce([0, 0, 1]).mockReturnValue([1, 0, 0])
    vi.mocked(faceCentroid).mockReturnValueOnce([0, 0, 0]).mockReturnValue([5, 0, 0])
    expect(() =>
      solveExtrude(
        oc,
        scope,
        table,
        { id: 'f1', extrude: { sketch: ['@b1/face/0', '@b2/face/0'], distance: 3 } },
        repo,
        {},
      ),
    ).toThrow(/not coplanar/)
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
      solveExtrude(
        oc,
        scope,
        table,
        { id: 'f1', extrude: { sketch: ['$skA', '$skB'], distance: 3 } },
        repo,
        {},
      ),
    ).toThrow(/spans two different sketch planes/)
  })

  it('surfaces an edge-profile ref no body can resolve', () => {
    // A B-rep edge pick that names no body in the store resolves to nothing;
    // with no other profile the collected error must fail the feature instead of
    // building a part from an empty profile.
    const repo = new Repository()
    expect(() =>
      solveExtrude(
        oc,
        new DisposeScope() as never,
        table,
        { id: 'f1', extrude: { sketch: ['?4;@body_x:edge:0'], distance: 3 } },
        repo,
        {},
      ),
    ).toThrow(/could not resolve profile edge/)
  })

  it('refuses up_to with a symmetric direction', () => {
    // A symmetric sweep has two directions; an up_to target has one. Refuse the
    // combination by name rather than picking a side silently.
    const repo = new Repository()
    vi.mocked(collectExtrudeLoops).mockImplementation(() => (
      { loops: [[{ entity_id: 'e0' }]], plane, sketchId: 'skA', face: null }
    ))
    expect(() =>
      solveExtrude(
        oc,
        scope,
        table,
        { id: 'f1', extrude: { sketch: '$sk', distance: 3, termination: 'up_to', up_to: '@target', direction: 'symmetric' } },
        repo,
        {},
      ),
    ).toThrow(/symmetric direction is not supported/)
  })
})
