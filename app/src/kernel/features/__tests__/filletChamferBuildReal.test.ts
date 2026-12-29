// @vitest-environment node
//
// Build-level fillet/chamfer tests using the OCC.js + Rust WASM build pipeline
// with a persistent HandleTable. Ports the build-layer fillet/chamfer scenarios
// from test_fillet_chamfer.py.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { ref, makeAncestryQuery, parseAncestry, constructionUuidToken } from '../../query'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import castBearingFilletDoc from '../__fixtures__/castBearingFilletDoc.json'
const oc = await loadOcc()
const solveBytes = loadSolver()

/** The query's construction UUID token (@u|<uuid>), the stable construction identity. */
const geomTokenOf = (q: string): string | undefined =>
  parseAncestry(q)[0].find((i) => i.startsWith('@u|'))

/** Replace the construction UUID token with a dead UUID that matches nothing,
 *  going through parse/re-emit so the wire format's length prefixes stay valid. */
function withDeadGeomToken(q: string): string {
  const [ids, tr] = parseAncestry(q)
  const dead = '@u|dead0000000000000000'
  return makeAncestryQuery(ids.map((i) => (i.startsWith('@u|') ? dead : i)), tr)
}

function rectSketch(sketchId: string, w: number, h: number, plane = '@builtin_plane_front') {
  return {
    id: sketchId, kind: 'sketch' as const, label: 'Rectangle', plane,
    entities: [
      { id: 'bottom', kind: 'line' as const }, { id: 'right', kind: 'line' as const },
      { id: 'top', kind: 'line' as const }, { id: 'left', kind: 'line' as const },
    ],
    initial: {
      bottom: [0, 0, w, 0], right: [w, 0, w, h],
      top: [w, h, 0, h], left: [0, h, 0, 0],
    },
    constraints: [
      { id: 'c1', kind: 'coincident' as const, a: { entity: 'bottom', point: 'end' as const }, b: { entity: 'right', point: 'start' as const } },
      { id: 'c2', kind: 'coincident' as const, a: { entity: 'right', point: 'end' as const }, b: { entity: 'top', point: 'start' as const } },
      { id: 'c3', kind: 'coincident' as const, a: { entity: 'top', point: 'end' as const }, b: { entity: 'left', point: 'start' as const } },
      { id: 'c4', kind: 'coincident' as const, a: { entity: 'left', point: 'end' as const }, b: { entity: 'bottom', point: 'start' as const } },
      { id: 'c5', kind: 'horizontal' as const, target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal' as const, target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical' as const, target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical' as const, target: { entity: 'left' } },
      { id: 'c9', kind: 'length' as const, target: { entity: 'bottom' }, value: w },
      { id: 'c10', kind: 'length' as const, target: { entity: 'left' }, value: h },
    ],
  }
}

function fullRectExtrudeSpec(w = 10, h = 10, d = 5): { features: Array<Record<string, unknown>> } {
  return { features: [
    rectSketch('sk1', w, h),
    { id: 'ex1', kind: 'extrude', sketch: '$sk1', distance: d, direction: 'normal', operation: 'new' },
  ]}
}

/** A 20x20x10 plate with a 90 degree countersink through it: the sink is the
 *  cone face a fillet pick has to expand to its two rims. */
function countersinkSpec(): { features: Array<Record<string, unknown>> } {
  return { features: [
    rectSketch('sk1', 20, 20),
    { id: 'ex1', kind: 'extrude', sketch: '$sk1', distance: 10, direction: 'normal', operation: 'new' },
    {
      id: 'skh', kind: 'sketch', label: 'Drill sites', plane: '@builtin_plane_front',
      entities: [{ id: 'p1', kind: 'point' }], initial: { p1: [10, 10] }, constraints: [],
    },
    {
      id: 'h1', kind: 'hole', hole: {
        sketch: '@skh', diameter: 4, depth_mode: 'through_all', style: 'countersink',
        cb_diameter: 12, cs_angle: 90, target: '@body_ex1',
      },
    },
  ]}
}

/** A round pin on the front plane, its two end rims the only circular edges. */
function pinSpec(radius: number, length: number): { features: Array<Record<string, unknown>> } {
  return {
    features: [
      {
        id: 'sk1', kind: 'sketch', label: 'Pin section', plane: '@builtin_plane_front',
        entities: [{ id: 'c1', kind: 'circle' }],
        initial: { c1: [0, 0, radius] },
        constraints: [
          { id: 'co1', kind: 'coincident', a: '$sk1c1center', b: '@builtin_origin' },
          { id: 'd1', kind: 'diameter', target: '$sk1c1', value: 2 * radius },
        ],
      },
      { id: 'ex1', kind: 'extrude', sketch: '$sk1', distance: length, direction: 'normal', operation: 'new' },
    ],
  }
}

/** The two circular end rims of the pin built from `pinSpec`. */
function pinRims(h: SharedHarness, radius: number, length: number): string[] {
  const spec = pinSpec(radius, length)
  const eq = (h.part(h.run(spec), 'body_ex1').edge_queries as string[]) ?? []
  return eq.filter((q) => q.includes('@sk1/c1') && q.endsWith(':edge'))
}

function assertMeshValid(mesh: Record<string, unknown>): void {
  const verts = mesh.vertices as number[][] | undefined
  const faces = mesh.faces as number[][] | undefined
  if (!verts || !faces) throw new Error('mesh missing vertices or faces')
  const n = verts.length
  if (n === 0) throw new Error('mesh has no vertices')
  if (faces.length === 0) throw new Error('mesh has no faces')
}

describe.skipIf(!oc || !solveBytes)('fillet chamfer build-level (real OCC + Rust solver)', () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    if (solveBytes) { resetSketchSolver(); setSketchSolver(solveBytes) }
  })

  it('fillet single edge via build pipeline', () => {
    // A single edge fillet on an extruded box produces a valid mesh.
    const spec = fullRectExtrudeSpec(10, 10, 5)
    const eq = (h.part(h.run(spec), 'body_ex1').edge_queries as string[]) ?? []
    spec.features.push({ id: 'fillet1', kind: 'fillet', edges: [eq[0]], radius: 1 })
    const r = h.run(spec)
    expect(h.res(r, 'fillet1').status).toBe('ok')
    const mesh = h.part(r, 'body_ex1').mesh as Record<string, unknown> | undefined
    expect(mesh).toBeDefined()
    if (mesh) assertMeshValid(mesh)
  })

  it('fillet multiple edges via build pipeline', () => {
    // Two edge fillet works.
    const spec = fullRectExtrudeSpec(10, 10, 5)
    const eq = (h.part(h.run(spec), 'body_ex1').edge_queries as string[]) ?? []
    spec.features.push({ id: 'fillet1', kind: 'fillet', edges: [eq[0], eq[1]], radius: 1 })
    const r = h.run(spec)
    expect(h.res(r, 'fillet1').status).toBe('ok')
    const mesh = h.part(r, 'body_ex1').mesh as Record<string, unknown> | undefined
    expect(mesh).toBeDefined()
    if (mesh) assertMeshValid(mesh)
  })

  it('fillet updates body mesh vertex count', () => {
    // Fillet adds tessellation detail.
    const spec = fullRectExtrudeSpec(10, 10, 5)
    const rBefore = h.run(spec)
    const vertsBefore = (h.part(rBefore, 'body_ex1').mesh as { vertices?: number[][] } | undefined)?.vertices?.length ?? 0

    const eq = (h.part(rBefore, 'body_ex1').edge_queries as string[]) ?? []
    spec.features.push({ id: 'fillet1', kind: 'fillet', edges: [eq[0]], radius: 2 })
    const rAfter = h.run(spec)
    const vertsAfter = (h.part(rAfter, 'body_ex1').mesh as { vertices?: number[][] } | undefined)?.vertices?.length ?? 0

    expect(vertsAfter).toBeGreaterThan(vertsBefore)
  })

  it('fillet roundtrip via edge queries from build output', () => {
    // Edge queries emitted by the build are consumed back as fillet input.
    const spec = fullRectExtrudeSpec(10, 10, 5)
    const r0 = h.run(spec)
    const eq = (h.part(r0, 'body_ex1').edge_queries as string[]) ?? []
    expect(eq.length).toBeGreaterThan(0)
    spec.features.push({ id: 'fillet1', kind: 'fillet', edges: [eq[0]], radius: 1 })
    const r = h.run(spec)
    expect(h.res(r, 'fillet1').status).toBe('ok')
  })

  it('chamfer single edge via build pipeline', () => {
    // Chamfer on an extruded box.
    const spec = fullRectExtrudeSpec(10, 10, 5)
    const eq = (h.part(h.run(spec), 'body_ex1').edge_queries as string[]) ?? []
    spec.features.push({ id: 'chamfer1', kind: 'chamfer', edges: [eq[0]], distance: 1 })
    const r = h.run(spec)
    expect(h.res(r, 'chamfer1').status).toBe('ok')
    expect(h.part(r, 'body_ex1').mesh).toBeDefined()
  })

  it('chamfer updates body mesh vertex count', () => {
    // Chamfer adds tessellation detail.
    const spec = fullRectExtrudeSpec(10, 10, 5)
    const rBefore = h.run(spec)
    const vertsBefore = (h.part(rBefore, 'body_ex1').mesh as { vertices?: number[][] } | undefined)?.vertices?.length ?? 0

    const eq = (h.part(rBefore, 'body_ex1').edge_queries as string[]) ?? []
    spec.features.push({ id: 'chamfer1', kind: 'chamfer', edges: [eq[0]], distance: 2 })
    const rAfter = h.run(spec)
    const vertsAfter = (h.part(rAfter, 'body_ex1').mesh as { vertices?: number[][] } | undefined)?.vertices?.length ?? 0

    expect(vertsAfter).toBeGreaterThan(vertsBefore)
  })

  it('chamfer chain after extrude', () => {
    // Extrude then chamfer.
    const spec = fullRectExtrudeSpec(10, 10, 5)
    const eq = (h.part(h.run(spec), 'body_ex1').edge_queries as string[]) ?? []
    spec.features.push({ id: 'chamfer1', kind: 'chamfer', edges: [eq[0]], distance: 1 })
    const r = h.run(spec)
    expect(h.res(r, 'chamfer1').status).toBe('ok')
    const mesh = h.part(r, 'body_ex1').mesh as Record<string, unknown> | undefined
    expect(mesh).toBeDefined()
    if (mesh) assertMeshValid(mesh)
  })

  it('fillet partial flags an edge the modifier refused as failed_edges', () => {
    // A radius that fits a large box but not a tiny one: the large edge
    // applies, the tiny edge RESOLVES but the modifier refuses it. The partial
    // result must report the tiny query in failed_edges (red in the UI), never
    // in unresolved_edges (strikethrough): re-picking cannot fix a bad radius.
    const skA = rectSketch('skA', 10, 10)
    const exA = { id: 'exA', kind: 'extrude', sketch: '$skA', distance: 5, direction: 'normal', operation: 'new' }
    const skB = {
      ...rectSketch('skB', 0.5, 0.5),
      initial: { bottom: [30, 0, 30.5, 0], right: [30.5, 0, 30.5, 0.5], top: [30.5, 0.5, 30, 0.5], left: [30, 0.5, 30, 0] },
    }
    const exB = { id: 'exB', kind: 'extrude', sketch: '$skB', distance: 0.5, direction: 'normal', operation: 'new' }
    const r0 = h.run({ features: [skA, exA as Record<string, unknown>, skB as Record<string, unknown>, exB as Record<string, unknown>] })
    const qA = (h.part(r0, 'body_exA').edge_queries as string[])[0]
    const qB = (h.part(r0, 'body_exB').edge_queries as string[])[0]
    const spec = {
      features: [skA, exA as Record<string, unknown>, skB as Record<string, unknown>, exB as Record<string, unknown>,
        { id: 'fil', kind: 'fillet', edges: [qA, qB], radius: 1 }],
    }
    const r = h.run(spec)
    expect(h.res(r, 'fil').status).toBe('partial')
    expect((h.res(r, 'fil').failed_edges as string[] | undefined) ?? []).toEqual([qB])
    expect((h.res(r, 'fil').unresolved_edges as string[] | undefined) ?? []).toEqual([])
  })

  it('fillet partial keeps unresolved and refused edges disjoint', () => {
    // A group can hold both a pick that resolves to nothing and one the
    // modifier refuses (radius too big for a tiny box). The stale pick must be
    // reported as unresolved (strikethrough) and the refused edge as failed
    // (red); the same query must never appear in both lists. A large box group
    // applies so the feature is partial, not a hard exception.
    const skA = rectSketch('skA', 10, 10)
    const exA = { id: 'exA', kind: 'extrude', sketch: '$skA', distance: 5, direction: 'normal', operation: 'new' }
    const skB = rectSketch('skB', 0.5, 0.5)
    const exB = { id: 'exB', kind: 'extrude', sketch: '$skB', distance: 0.5, direction: 'normal', operation: 'new' }
    const r0 = h.run({ features: [skA, exA as Record<string, unknown>, skB, exB as Record<string, unknown>] })
    const qA = (h.part(r0, 'body_exA').edge_queries as string[])[0]
    const qB = (h.part(r0, 'body_exB').edge_queries as string[])[0]
    const spec = {
      features: [skA, exA as Record<string, unknown>, skB, exB as Record<string, unknown>,
        { id: 'fil', kind: 'fillet', edges: [qA, '?body_exB:edge:99', qB], radius: 1 }],
    }
    const r = h.run(spec)
    expect(h.res(r, 'fil').status).toBe('partial')
    expect((h.res(r, 'fil').unresolved_edges as string[] | undefined) ?? []).toEqual(['?body_exB:edge:99'])
    expect((h.res(r, 'fil').failed_edges as string[] | undefined) ?? []).toEqual([qB])
  })

  it('fillet partial when some edges unresolvable', () => {
    // One resolvable + one missing edge → partial status, body still filleted.
    const spec = fullRectExtrudeSpec(10, 10, 5)
    const r0 = h.run(spec)
    const validQ = (h.part(r0, 'body_ex1').edge_queries as string[])[0]
    spec.features.push({ id: 'fil', kind: 'fillet', edges: [validQ, '?body_nonexistent:edge:0'], radius: 1 })
    const r = h.run(spec)
    expect(h.res(r, 'fil').status).toBe('partial')
    expect((h.res(r, 'fil').body_ids as string[]) ?? []).toEqual(['body_ex1'])
    // The stale pick matched no edge, so the UI strikes it through; it must not
    // be reported as a resolved-but-refused edge.
    expect((h.res(r, 'fil').unresolved_edges as string[] | undefined) ?? []).toEqual(['?body_nonexistent:edge:0'])
    expect((h.res(r, 'fil').failed_edges as string[] | undefined) ?? []).toEqual([])
  })

  it('applies the admissible edges of a ten-edge casting fillet and flags the refused pair', { timeout: 120_000 }, () => {
    // The cast-bearing repro: ten picked edges in one fillet make
    // BRepFilletAPI's Build throw, but eight of them build as one operation and
    // the remaining two refuse even alone. The result must be a real geometry
    // change with those two queries in failed_edges, not a green no-op and not
    // a body left at its pre-fillet state.
    const allFeatures = castBearingFilletDoc.features as Array<Record<string, unknown>>
    const before = h.run({ features: allFeatures.filter((f) => f.id !== 'fi1') })
    const edgesBefore = (h.part(before, 'body_ex_web').edge_queries as string[]).length

    const r = h.run({ features: allFeatures })
    const res = h.res(r, 'fi1')
    const fillet = allFeatures.find((f) => f.id === 'fi1')!.fillet as { edges: string[] }
    expect(res.status).toBe('partial')
    expect(res.failed_edges as string[]).toEqual([fillet.edges[2], fillet.edges[3]])
    expect(res.unresolved_edges as string[] | undefined).toEqual([])
    expect((res.body_ids as string[]) ?? []).toEqual(['body_ex_web'])
    const edgesAfter = (h.part(r, 'body_ex_web').edge_queries as string[]).length
    expect(edgesAfter).toBeGreaterThan(edgesBefore)
  })

  it('fillet then chamfer on same body', () => {
    /**
     * Sequential fillet+chamfer on the same extruded box. Edge indices shift after fillet; use
     * legacy index-form queries to reference surviving edges.
     */
    const spec = fullRectExtrudeSpec(10, 10, 5)
    spec.features.push({ id: 'fillet1', kind: 'fillet', edges: ['?body_ex1:edge:0'], radius: 1 })
    // The alias is numbered by the geometric sort index (the same order the
    // display emits), not TopExp traversal order; edge 1 is a surviving straight
    // edge, away from the blend's corner that OCC refuses to modify again.
    spec.features.push({ id: 'chamfer1', kind: 'chamfer', edges: ['?body_ex1:edge:1'], distance: 0.5 })
    const r = h.run(spec)
    expect(h.res(r, 'fillet1').status).toBe('ok')
    expect(h.res(r, 'chamfer1').status).toBe('ok')
    expect(h.part(r, 'body_ex1').mesh).toBeDefined()
  })

  it('fillet respects edge list, single edge < all edges vertex count', () => {
    // Single-edge fillet produces fewer vertices than an all-12-edge fillet.
    const r1 = h.run(fullRectExtrudeSpec(10, 10, 5))
    const eq = (h.part(r1, 'body_ex1').edge_queries as string[]) ?? []
    const spec1 = fullRectExtrudeSpec(10, 10, 5)
    spec1.features.push({ id: 'fillet1', kind: 'fillet', edges: [eq[0]], radius: 1 })
    const vr1 = h.run(spec1)
    const verts1 = ((h.part(vr1, 'body_ex1').mesh as { vertices?: unknown[][] })?.vertices?.length) ?? 0

    const specAll = fullRectExtrudeSpec(10, 10, 5)
    const rAll = h.run(specAll)
    const eqAll = (h.part(rAll, 'body_ex1').edge_queries as string[]) ?? []
    specAll.features.push({ id: 'fillet1', kind: 'fillet', edges: eqAll.slice(0, 12), radius: 1 })
    const vrAll = h.run(specAll)
    const vertsAll = ((h.part(vrAll, 'body_ex1').mesh as { vertices?: unknown[][] })?.vertices?.length) ?? 0

    expect(verts1).toBeLessThan(vertsAll)
  })

  it('multiple sequential fillet features', () => {
    // Two fillet features in sequence on the same body.
    const spec = fullRectExtrudeSpec(10, 10, 5)
    const r0 = h.run(spec)
    const eq = (h.part(r0, 'body_ex1').edge_queries as string[]) ?? []
    spec.features.push({ id: 'fillet1', kind: 'fillet', edges: [eq[0]], radius: 1 })
    const r1 = h.run(spec)
    expect(h.res(r1, 'fillet1').status).toBe('ok')

    // After fillet1, pick an edge carrying a construction UUID so the second
    // fillet resolves through the @u| identity tier. It must sit AWAY from the
    // first blend's corner: OCC refuses to blend an edge that shares that
    // corner (build_failed), and that refusal now surfaces as a feature
    // exception instead of being swallowed into a green ok.
    const eqAfter = (h.part(r1, 'body_ex1').edge_queries as string[]) ?? []
    const resolvableEdge = eqAfter.find((q) => q.includes('@u|') && q.includes('right@cls_xp'))
    expect(resolvableEdge).toBeDefined()
    spec.features.push({ id: 'fillet2', kind: 'fillet', edges: [resolvableEdge], radius: 0.5 })
    const r2 = h.run(spec)
    expect(h.res(r2, 'fillet2').status).toBe('ok')
  })

  it('fillet stale body token follows geometry', () => {
    // A stale @body token must not misroute the fillet, geometry wins.
    // Two disjoint boxes
    const spec = { features: [
      { ...rectSketch('skA', 10, 10, '@builtin_plane_top'), initial: { bottom: [0, 0, 10, 0], right: [10, 0, 10, 10], top: [10, 10, 0, 10], left: [0, 10, 0, 0] }, constraints: rectSketch('skA', 10, 10, '@builtin_plane_top').constraints },
      { id: 'exA', kind: 'extrude', sketch: '$skA', distance: 5, direction: 'normal', operation: 'new' },
      { ...rectSketch('skB', 10, 10, '@builtin_plane_top'), initial: { bottom: [30, 0, 40, 0], right: [40, 0, 40, 10], top: [40, 10, 30, 10], left: [30, 10, 30, 0] }, constraints: rectSketch('skB', 10, 10, '@builtin_plane_top').constraints },
      { id: 'exB', kind: 'extrude', sketch: '$skB', distance: 5, direction: 'normal', operation: 'new' },
    ]}
    const r0 = h.run(spec)
    const qB = (h.part(r0, 'body_exB').edge_queries as string[])[0]
    expect(qB).toContain('@body_exB')

    const staleQ = qB.replace('@body_exB', '@body_exA');
    (spec.features as Array<Record<string, unknown>>).push({ id: 'fil', kind: 'fillet', edges: [staleQ], radius: 1 })
    const r = h.run(spec)
    expect(h.res(r, 'fil').status).toBe('ok')
    expect((h.res(r, 'fil').body_ids as string[]) ?? []).toEqual(['body_exB'])
  })

  it('fillet asymmetry delete, unrelated body delete keeps fillet ok', () => {
    // Deleting an unrelated body must not break a fillet.
    // Build two independent boxes, then add fillet on second
    const skB = { ...rectSketch('skB', 10, 10, '@builtin_plane_top'), initial: { bottom: [30, 0, 40, 0], right: [40, 0, 40, 10], top: [40, 10, 30, 10], left: [30, 10, 30, 0] }, constraints: rectSketch('skB', 10, 10, '@builtin_plane_top').constraints }
    const exB = { id: 'exB', kind: 'extrude', sketch: '$skB', distance: 5, direction: 'normal', operation: 'new' }
    const filB = { id: 'filB', kind: 'fillet', edges: ['?body_exB:edge:0'], radius: 1 }

    // Delete exA (unrelated): filB still succeeds.
    const rDelA = h.run({ features: [skB, exB as Record<string, unknown>, filB as Record<string, unknown>] })
    expect(h.res(rDelA, 'filB').status).toBe('ok')

    // Delete exB (its own body): filB fails, but exA is ok.
    const skA = { ...rectSketch('skA', 10, 10, '@builtin_plane_top'), initial: { bottom: [0, 0, 10, 0], right: [10, 0, 10, 10], top: [10, 10, 0, 10], left: [0, 10, 0, 0] }, constraints: rectSketch('skA', 10, 10, '@builtin_plane_top').constraints }
    const exA = { id: 'exA', kind: 'extrude', sketch: '$skA', distance: 5, direction: 'normal', operation: 'new' }
    const rDelB = h.run({ features: [skA, exA as Record<string, unknown>, filB as Record<string, unknown>] })
    expect(h.res(rDelB, 'filB').status).toBe('exception')
    expect(h.res(rDelB, 'exA').status).toBe('ok')
  })

  it('fillet all edges missing is hard exception', () => {
    // If no edges resolve, the fillet hard-fails with 'no edges resolved'.
    const spec = fullRectExtrudeSpec(10, 10, 5)
    spec.features.push({ id: 'fil', kind: 'fillet', edges: ['?body_nonexistent:edge:0'], radius: 1 })
    const r = h.run(spec)
    expect(h.res(r, 'fil').status).toBe('exception')
    expect(String(h.res(r, 'fil').exception ?? '')).toContain('no edges resolved')
  })

  // Fillet `edgeQ` on the 10x10x`d` box; the fillet result.
  function filletOn(edgeQ: string, d = 5, radius = 0.5): Record<string, unknown> {
    const s = fullRectExtrudeSpec(10, 10, d)
    s.features.push({ id: 'fil', kind: 'fillet', edges: [edgeQ], radius })
    return h.res(h.run(s), 'fil') as Record<string, unknown>
  }

  it('a dead construction UUID goes red instead of recovering a differently-named edge', () => {
    /**
     * Every box edge carries its own construction UUID, so once the query's
     * UUID matches nothing, any edge the ancestral net could hand back is by
     * construction a different one (weakerTierFilter). The fillet must fail
     * loud, never land on an edge recovered by lineage + classifiers alone.
     */
    const r0 = h.run(fullRectExtrudeSpec(10, 10, 5))
    const q = (h.part(r0, 'body_ex1').edge_queries as string[])[0]
    expect(q.startsWith('?')).toBe(true)
    expect(geomTokenOf(q)).toBeDefined()

    expect(filletOn(q).status).toBe('ok')
    const stale = filletOn(withDeadGeomToken(q))
    expect(stale.status).toBe('exception')
    expect(String(stale.exception ?? '')).toContain('no edges resolved')
  })

  it('fillet with stale hash and ambiguous ancestry is hard exception', () => {
    /**
     * Feature+body tokens alone match every edge of the box; with a dead UUID
     * and no classifier to narrow, resolution must fail loud instead of
     * silently filleting an arbitrary edge.
     */
    const spec = fullRectExtrudeSpec(10, 10, 5)
    const q = makeAncestryQuery(
      [constructionUuidToken('deadbeef00000001'), ref('ex1'), ref('body_ex1')],
      'straightedge',
    )
    spec.features.push({ id: 'fil', kind: 'fillet', edges: [q], radius: 0.5 })
    const r = h.run(spec)
    expect(h.res(r, 'fil').status).toBe('exception')
    expect(String(h.res(r, 'fil').exception ?? '')).toContain('no edges resolved')
  })

  it('fillet survives extrude distance change (construction identity stability)', () => {
    /**
     * Construction UUIDs (@u|) are geometry-independent, so a fillet picked
     * at d=5 resolves identically when the body is rebuilt at d=8 through the
     * UUID tier. A dead UUID goes red rather than recovering by lineage.
     */
    const eq5 = (h.part(h.run(fullRectExtrudeSpec(10, 10, 5)), 'body_ex1').edge_queries as string[]) ?? []
    const eq8 = (h.part(h.run(fullRectExtrudeSpec(10, 10, 8)), 'body_ex1').edge_queries as string[]) ?? []
    // All @u| construction UUIDs are stable across distance changes.
    const uuids5 = new Set(eq5.map(geomTokenOf).filter(Boolean))
    const uuids8 = new Set(eq8.map(geomTokenOf).filter(Boolean))
    expect(uuids5.size).toBeGreaterThan(0)
    for (const u of uuids5) expect(uuids8.has(u)).toBe(true)

    // A pick made at d=5 fillets the same edge of the d=8 body as the d=8 pick
    // carrying the same UUID.
    const q8 = eq8.find((q) => geomTokenOf(q) === geomTokenOf(eq5[0]))
    expect(q8).toBeDefined()
    const picked5 = filletOn(eq5[0], 8, 1)
    const picked8 = filletOn(q8!, 8, 1)
    expect(picked5.status).toBe('ok')
    expect(picked8.status).toBe('ok')
    const a = (picked5.handle as { anchor: number[] }).anchor
    const b = (picked8.handle as { anchor: number[] }).anchor
    a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 9))
    expect(filletOn(withDeadGeomToken(eq5[0]), 8, 1).status).toBe('exception')
  })

  it('stale UUID on modifier-created edge resolves or fails loud', () => {
    /**
     * After a fillet, edges created by the modifier report their creator as
     * the fillet feature instead of the extrude. A stale (dead) UUID on such
     * an edge must either resolve through stable ancestry (with correct
     * anchor) or fail loud -- never fillet a sibling edge silently.
     */
    const base = (): { features: Array<Record<string, unknown>> } => {
      const s = fullRectExtrudeSpec(10, 10, 5)
      s.features.push({ id: 'fillet1', kind: 'fillet', edges: ['?body_ex1:edge:0'], radius: 1 })
      return s
    }
    const r0 = h.run(base())
    expect(h.res(r0, 'fillet1').status).toBe('ok')
    // Use an edge from the filleted body that carries a @u| token
    // (surviving edges that kept their construction UUID).
    const eqFilleted = (h.part(r0, 'body_ex1').edge_queries as string[]) ?? []
    const edgeQ = eqFilleted.find((q) => geomTokenOf(q) !== undefined)
    expect(edgeQ).toBeDefined()

    const staleQ = withDeadGeomToken(edgeQ!)
    const run2 = (q: string): ReturnType<typeof h.run> => {
      const s = base()
      s.features.push({ id: 'fillet2', kind: 'fillet', edges: [q], radius: 0.3 })
      return h.run(s)
    }
    const rStale = run2(staleQ)
    const status = h.res(rStale, 'fillet2').status
    if (status === 'ok') {
      const rFresh = run2(edgeQ!)
      expect(h.res(rFresh, 'fillet2').status).toBe('ok')
      const a = (h.res(rStale, 'fillet2').handle as { anchor: number[] }).anchor
      const b = (h.res(rFresh, 'fillet2').handle as { anchor: number[] }).anchor
      a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 9))
    } else {
      expect(status).toBe('exception')
    }
  })

  it('a dead UUID on a classifier-distinguished sibling edge goes red, not to the sibling', () => {
    /**
     * A slot cuts a rim edge in two: the halves share every lineage token but
     * the number of their piece, and differ in @cls_* spatial role. With the
     * query's UUID dead neither may be recovered, even the one the classifiers
     * would pick: the fillet fails loud. Classifier narrowing among UUID-less
     * siblings is unit-tested in queryClassifier.
     */
    const slotted = (): { features: Array<Record<string, unknown>> } => {
      const spec = fullRectExtrudeSpec(20, 20, 5)
      const slot = rectSketch('sk2', 4, 30)
      spec.features.push(
        { ...slot, initial: { bottom: [8, -5, 12, -5], right: [12, -5, 12, 25], top: [12, 25, 8, 25], left: [8, 25, 8, -5] } },
        { id: 'ex2', kind: 'extrude', sketch: '$sk2', distance: 2, direction: 'normal', operation: 'cut' },
      )
      return spec
    }
    const filletSlotted = (q: string): Record<string, unknown> => {
      const spec = slotted()
      spec.features.push({ id: 'fil', kind: 'fillet', edges: [q], radius: 0.5 })
      return h.res(h.run(spec), 'fil')
    }
    const eq = (h.part(h.run(slotted()), 'body_ex1').edge_queries as string[]) ?? []
    const sigNoCls = (q: string): string => {
      const [ids, tr] = parseAncestry(q)
      const own = ids.filter((i) => !i.startsWith('@cls_') && !i.startsWith('@u|') && !i.startsWith('end|'))
      return makeAncestryQuery(own.map((i) => i.replace(/\|split\.\d+$/, '')), tr)
    }
    const target = eq.find(
      (q) => q.includes('/cap|') && eq.some((o) => o !== q && sigNoCls(o) === sigNoCls(q)),
    )
    expect(target).toBeDefined()

    expect(filletSlotted(target!).status).toBe('ok')
    expect(filletSlotted(withDeadGeomToken(target!)).status).toBe('exception')
  })

  it('a dead UUID on one of the two rims of a sketch line stays on its own side', () => {
    const eq = (h.part(h.run(fullRectExtrudeSpec(10, 10, 5)), 'body_ex1').edge_queries as string[]) ?? []
    const rims = eq.filter((q) => q.includes('@sk1/bottom') && q.includes('/cap|'))
    expect(rims).toHaveLength(2)
    for (const rim of rims) {
      const dead = filletOn(withDeadGeomToken(rim))
      expect(dead.status).toBe('ok')
      expect(dead.handle).toEqual(filletOn(rim).handle)
    }
    expect(filletOn(rims[0]).handle).not.toEqual(filletOn(rims[1]).handle)
  })

  it('fillet populates brepDiff on the modified body', () => {
    // After fillet, the body checkpoint must carry a non-null brep_diff.
    const spec = fullRectExtrudeSpec(10, 10, 5)
    const eq = (h.part(h.run(spec), 'body_ex1').edge_queries as string[]) ?? []
    spec.features.push({ id: 'fillet1', kind: 'fillet', edges: [eq[0]], radius: 1 })
    const r = h.run(spec)
    expect(h.res(r, 'fillet1').status).toBe('ok')
    const ckp = r._build_state!.checkpoints['fillet1']
    const part = ckp.body_store_snapshot['body_ex1']
    expect(part).toBeDefined()
    expect(part.brep_diff).not.toBeNull()
    expect((part.brep_diff as { new_edges: unknown[] }).new_edges.length).toBeGreaterThan(0)
  })

  it('chamfer populates brepDiff on the modified body', () => {
    // After chamfer, the body checkpoint must carry a non-null brep_diff.
    const spec = fullRectExtrudeSpec(10, 10, 5)
    const eq = (h.part(h.run(spec), 'body_ex1').edge_queries as string[]) ?? []
    spec.features.push({ id: 'chamfer1', kind: 'chamfer', edges: [eq[0]], distance: 1 })
    const r = h.run(spec)
    expect(h.res(r, 'chamfer1').status).toBe('ok')
    const ckp = r._build_state!.checkpoints['chamfer1']
    const part = ckp.body_store_snapshot['body_ex1']
    expect(part).toBeDefined()
    expect(part.brep_diff).not.toBeNull()
    expect((part.brep_diff as { new_edges: unknown[] }).new_edges.length).toBeGreaterThan(0)
  })

  it('a fillet on both ends of a short pin refuses the end it could not blend', () => {
    // Two r3 blends need 6 mm of a 5 mm pin. OCC reports the pick ok as two
    // overlapping solids that each blend one end; the extra solid must go and
    // the bare edge must be refused so the user learns one pick did nothing.
    const rims = pinRims(h, 3, 5)
    expect(rims).toHaveLength(2)
    const spec = pinSpec(3, 5)
    spec.features.push({ id: 'fil', kind: 'fillet', edges: rims, radius: 3 })
    const res = h.res(h.run(spec), 'fil')
    expect(res.status).toBe('partial')
    expect(res.body_ids).toEqual(['body_ex1'])
    expect((res.unresolved_edges as string[] | undefined) ?? []).toEqual([])
    expect(res.failed_edges as string[] | undefined).toHaveLength(1)
    expect(rims).toContain((res.failed_edges as string[])[0])
  })

  it('a fillet on both ends of a 6 mm pin refuses one rim at the equator', () => {
    // At length 6 the two r3 blends meet at the cylinder's equator, and OCC's
    // fillet builder refuses one rim instead of building both; the refusal
    // must surface, not silently leave one end plain.
    const rims = pinRims(h, 3, 6)
    expect(rims).toHaveLength(2)
    const spec = pinSpec(3, 6)
    spec.features.push({ id: 'fil', kind: 'fillet', edges: rims, radius: 3 })
    const res = h.res(h.run(spec), 'fil')
    expect(res.status).toBe('partial')
    expect(res.body_ids).toEqual(['body_ex1'])
    expect((res.unresolved_edges as string[] | undefined) ?? []).toEqual([])
    expect(res.failed_edges as string[] | undefined).toHaveLength(1)
    expect(rims).toContain((res.failed_edges as string[])[0])
    expect(String(res.exception ?? '')).toContain('could not be built')
  })

  it('a fillet on both ends of a long pin blends both rims', () => {
    // 10 mm leaves room for the two 3 mm setbacks.
    const rims = pinRims(h, 3, 10)
    expect(rims).toHaveLength(2)
    const spec = pinSpec(3, 10)
    spec.features.push({ id: 'fil', kind: 'fillet', edges: rims, radius: 3 })
    const res = h.res(h.run(spec), 'fil')
    expect(res.status).toBe('ok')
    expect(res.body_ids).toEqual(['body_ex1'])
    expect((res.failed_edges as string[] | undefined) ?? []).toEqual([])
  })

  it('a chamfer on both ends of a short pin refuses the end it could not chamfer', () => {
    // The same overcommit through the chamfer builder: two 3 mm chamfers on a
    // 5 mm pin cannot both exist, so one body and one refused rim remain.
    const rims = pinRims(h, 3, 5)
    expect(rims).toHaveLength(2)
    const spec = pinSpec(3, 5)
    spec.features.push({ id: 'ch', kind: 'chamfer', edges: rims, distance: 3 })
    const res = h.res(h.run(spec), 'ch')
    expect(res.status).toBe('partial')
    expect(res.body_ids).toEqual(['body_ex1'])
    expect((res.unresolved_edges as string[] | undefined) ?? []).toEqual([])
    expect(res.failed_edges as string[] | undefined).toHaveLength(1)
    expect(rims).toContain((res.failed_edges as string[])[0])
  })

  it('a chamfer on both ends of a long-enough pin chamfers both rims', () => {
    // 6 mm is exactly the two 3 mm setbacks and 10 mm leaves room.
    for (const length of [6, 10]) {
      const rims = pinRims(h, 3, length)
      expect(rims).toHaveLength(2)
      const spec = pinSpec(3, length)
      spec.features.push({ id: 'ch', kind: 'chamfer', edges: rims, distance: 3 })
      const res = h.res(h.run(spec), 'ch')
      expect(res.status).toBe('ok')
      expect(res.body_ids).toEqual(['body_ex1'])
      expect((res.failed_edges as string[] | undefined) ?? []).toEqual([])
    }
  })

  it('a countersink cone face pick expands to its rim edges', () => {
    // The cone face of a countersink used to fall through the face-query
    // predicate (it listed `face`, `flatface` and `cylinderface` only), so the
    // pick went to the edge repository, resolved no edge and the fillet had
    // nothing to round.
    const spec = countersinkSpec()
    const base = h.run(spec)
    const faces = ((h.part(base, 'body_ex1').mesh as { face_queries?: string[] }).face_queries) ?? []
    const cones = faces.filter((q) => q.includes(':coneface'))
    expect(cones).toHaveLength(1)
    const edgesBefore = ((h.part(base, 'body_ex1').edge_queries as string[]) ?? []).length

    spec.features.push({ id: 'fi1', kind: 'fillet', fillet: { edges: cones, radius: 0.5 } })
    const r = h.run(spec)
    const res = h.res(r, 'fi1')
    expect(res.unresolved_edges as string[] | undefined).toBeUndefined()
    expect(res.failed_edges as string[] | undefined).toBeUndefined()
    expect(res.status).toBe('ok')
    // Both rims of the cone got a blend: two new circular edges.
    const edgesAfter = ((h.part(r, 'body_ex1').edge_queries as string[]) ?? []).length
    expect(edgesAfter).toBeGreaterThan(edgesBefore)
  })
})
