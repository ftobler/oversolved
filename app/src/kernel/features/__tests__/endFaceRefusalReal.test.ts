// @vitest-environment node
//
// A blend refused at a small END face (plan bug-fillet-end-cap-sliver).
//
// The enclosure lip's r9 blend runs past a small triangle the picked edge ends
// on. With the prism fallback off, OCC refuses, and the refusal says only that
// it could not be built with the asked value: no consumed face, no measured
// limit and no fix (user decision, 2026-12-13). Whether the fallback builds that
// pick is pinned in endFacePrismReal.test.ts.
//
// Real kernel, gated like the other Real suites.

import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { DisposeScope } from '../../occ/disposeScope'
import { makeEdgeIndexCache, resolveEdgesWithIndex } from '../filletChamfer'
import { makeFilletPrismFallback, setEndFacePrismEnabledForTest } from '../endFaceBlend'
import { tangentChain } from '../tangentChain'
import { partAt, enclosureBase } from './enclosureFixture'
import type { OccShape } from '../../occ/occTypes'

const oc = await loadOcc()
const solveBytes = loadSolver()

describe.skipIf(!oc || !solveBytes)('fillet end-face refusal text (real OCC + Rust solver)', () => {
  const h = new SharedHarness(oc!)
  beforeAll(() => {
    if (solveBytes) { resetSketchSolver(); setSketchSolver(solveBytes) }
  })
  afterEach(() => setEndFacePrismEnabledForTest(true))

  it('refuses the 1.0627 end-face pick with the plain text and no limit', () => {
    // The fallback is off here so the refusal path is the one under test; with
    // it on the same pick builds (the prism test pins that).
    setEndFacePrismEnabledForTest(false)
    const { spec, lipEdges } = enclosureBase(h)
    spec.features.push({ id: 'fi2', kind: 'fillet', fillet: { edges: lipEdges, radius: 2 } })
    const res = h.res(h.run(spec), 'fi2')
    expect(res.status).toBe('exception')
    const message = String(res.exception ?? '')
    expect(message).toContain('fillet: body_ex1: could not be built with radius 2 on the picked edge(s)')
    for (const claim of ['consumes', 'end face', 'use <', 'smaller', 'fillet_corners']) {
      expect(message).not.toContain(claim)
    }

    // Below the face's reach the same pick builds, which is what the removed
    // limit used to promise; the refusal above makes no claim about it.
    spec.features[spec.features.length - 1] = { id: 'fi2', kind: 'fillet', fillet: { edges: lipEdges, radius: 1.0 } }
    expect(h.res(h.run(spec), 'fi2').status).toBe('ok')
  }, 180_000)

  it('a chamfer distance past the same end face refuses with the plain text', () => {
    setEndFacePrismEnabledForTest(false)
    const { spec, lipEdges } = enclosureBase(h)
    spec.features.push({ id: 'ch1', kind: 'chamfer', chamfer: { edges: lipEdges, distance: 2, kind: 'distance', angle: 45 } })
    const res = h.res(h.run(spec), 'ch1')
    expect(res.status).toBe('exception')
    const message = String(res.exception ?? '')
    expect(message).toContain('chamfer: body_ex1: could not be built with distance 2 on the picked edge(s)')
    for (const claim of ['consumes', 'end face', 'use <', 'smaller', 'fillet_corners']) {
      expect(message).not.toContain(claim)
    }
  }, 180_000)

  it('a plain lip fillets at r2: the end face is not the plate top', () => {
    // No r12 on the plate, so the lip sits wholly on it and its edge ends on the
    // big plate top face. That face is not consumed at r2, and the build is a
    // plain success (the fallback is on and must not be involved).
    const { spec, lipEdges } = enclosureBase(h, { cornerFillet: false })
    spec.features.push({ id: 'fi2', kind: 'fillet', fillet: { edges: lipEdges, radius: 2 } })
    const res = h.res(h.run(spec), 'fi2')
    expect(res.status).toBe('ok')
    expect(res.solver_note).toBeUndefined()
  }, 180_000)

  it('a tapered lip is never handed to the prism cut', () => {
    // A tapered lip: its side faces are B-spline surfaces on exact planes and its
    // upright edges B-spline curves on exact lines. The bottom cap is not square
    // to the picked edge, so the prism is not the rolling-ball result and the
    // fallback refuses the edge. The maker builds r2 regardless, which is why
    // the old consumed-end-face wording was a claim about a build that worked.
    const { lipEdges, result } = enclosureBase(h, { taper: 10 })
    const part = partAt(result, 'ex2')
    const scope = new DisposeScope()
    const shape = h.table.get<OccShape>(part.shape!)
    const indexFor = makeEdgeIndexCache(oc!, scope, h.table)
    const picked = resolveEdgesWithIndex(oc!, scope, h.table, part, indexFor(part), lipEdges)
    expect(picked).toHaveLength(4)

    const fallback = makeFilletPrismFallback(2, 'fi2')
    for (const edge of picked) expect(fallback.qualifies(oc!, scope, shape, edge, picked)).toBe(false)
    scope.dispose()
  }, 180_000)

  it('a tangent-chain pick is never handed to the prism cut', () => {
    // The plate's boundary is a rounded rectangle: each straight side is
    // G1-continuous with the r12 corner arc beside it. OCC follows that joint, a
    // prism cannot, so every edge whose chain is longer than itself is refused.
    const { result } = enclosureBase(h)
    const part = partAt(result, 'ex2')
    const scope = new DisposeScope()
    const shape = h.table.get<OccShape>(part.shape!)
    const indexFor = makeEdgeIndexCache(oc!, scope, h.table)
    const plateQueries = ((h.part(result, 'body_ex1').edge_queries as string[]) ?? []).filter((q) => q.includes('@ex1@'))
    const picked = resolveEdgesWithIndex(oc!, scope, h.table, part, indexFor(part), plateQueries)
    const fallback = makeFilletPrismFallback(2, 'fi2')
    let chained = 0
    let qualified = 0
    for (const edge of picked) {
      if (tangentChain(oc!, shape, [edge]).chain <= 1) continue
      chained++
      if (fallback.qualifies(oc!, scope, shape, edge, picked)) qualified++
    }
    expect(chained).toBeGreaterThan(0)
    expect(qualified).toBe(0)
    scope.dispose()
  }, 180_000)
})
