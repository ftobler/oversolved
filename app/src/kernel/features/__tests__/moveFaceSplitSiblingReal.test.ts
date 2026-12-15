// @vitest-environment node
//
// Regression for the 2026-12-15 reports `move_face_linked` and
// `move_face_rebuild_error`: a 60x40x30 block with a slot cut through its top
// (extrude 2), then a 7.3 chamfer on the long top edges. The slot splits each
// chamfered edge, so chamfer 2 makes two coplanar faces per side, one on each
// lug. Moving the +x half:
//   - by -5 cut BOTH halves, because the boundaryless cutter's half-space covers
//     the other lug's half too;
//   - by +1 was refused as a boolean split, with a doubled prefix and raw
//     queries in the text, and the drag arrow vanished.
// The halves are different outcrops (the slot separates them, they share no
// edge or vertex), so the move takes only the picked half, both ways.
//
// Skips when OCC.js or the Rust solver is absent.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { DisposeScope } from '../../occ/disposeScope'
import { volumeOf } from '../../occ/volume'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { leakedIds } from '@/testing/warningText'
import type { BuildResponse } from '../../builder'
import type { OccShape } from '../../occ/occTypes'
import fixture from './fixtures/moveFaceSplitSibling.json'

const oc = await loadOcc()
const solveBytes = loadSolver()

const PART = 'body_DJLCviLHWoYen_heqz06T_AM'
const CHAMFER = '2a-M1eulSTTJs_Ic_1c4OqZV'
const MOVE = 'YMpEvRWuz7r1xF19IYC8pHMA'
const S = Math.SQRT1_2

type Feature = Record<string, unknown>
const FEATURES = (fixture as { features: Feature[] }).features
const BASE_FEATURES = FEATURES.filter((f) => f.id !== MOVE)
// The report's stored pick verbatim: chamfer 2's face on the +x lug.
const REPORT_PICK = ((FEATURES.find((f) => f.id === MOVE)?.move_face as { faces: string[] }).faces)[0]

interface FaceInfo { normal?: number[]; centroid?: number[]; area?: number }
interface PartView { mesh?: { face_queries?: string[]; face_data?: FaceInfo[] } }
interface Face { query: string; normal: number[]; centroid: number[] }

function faces(part: PartView): Face[] {
  const queries = part.mesh?.face_queries ?? []
  const data = part.mesh?.face_data ?? []
  const out: Face[] = []
  queries.forEach((query, i) => {
    const n = data[i]?.normal
    const c = data[i]?.centroid
    if (n !== undefined && c !== undefined) out.push({ query, normal: n, centroid: c })
  })
  return out
}

/** The faces with the chamfer's +y+z normal, sorted -x first. */
function chamferHalves(part: PartView): Face[] {
  return faces(part)
    .filter((f) => Math.abs(f.normal[0]) < 1e-6 && Math.abs(f.normal[1] - S) < 1e-6 && Math.abs(f.normal[2] - S) < 1e-6)
    .sort((a, b) => a.centroid[0] - b.centroid[0])
}

/** Signed offset of a point from the original chamfer plane along its normal. */
function planeOffset(c: number[]): number {
  // The chamfer plane passes through (y=30, z=12.7) with normal (0, 1, 1)/sqrt2.
  return ((c[1] - 30) + (c[2] - 12.7)) * S
}

function withMove(featureFaces: string[], distance: number): Feature {
  return {
    features: [
      ...BASE_FEATURES,
      { id: MOVE, kind: 'move_face', label: 'move_face 2', move_face: { faces: featureFaces, distance } },
    ],
  }
}

describe.skipIf(!oc || !solveBytes)('move face on one of two split chamfer halves (real OCC)', () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })

  function volumeAt(result: BuildResponse, featureId: string): number {
    const handle = result._build_state.checkpoints[featureId]?.body_store_snapshot?.[PART]?.shape
    if (!handle) throw new Error(`no checkpoint shape for ${featureId}/${PART}`)
    const scope = new DisposeScope()
    try {
      return volumeOf(oc!, scope, h.table.get<OccShape>(handle))
    } finally {
      scope.dispose()
    }
  }

  it('the base body carries the two coplanar chamfer halves, one per lug', () => {
    const base = h.run({ features: BASE_FEATURES })
    expect(h.res(base, CHAMFER).status).toBe('ok')
    const halves = chamferHalves(h.part(base, PART) as PartView)
    expect(halves).toHaveLength(2)
    expect(halves[0].centroid[0]).toBeLessThan(0)
    expect(halves[1].centroid[0]).toBeGreaterThan(0)
    for (const half of halves) expect(planeOffset(half.centroid)).toBeCloseTo(0, 6)
    expect(REPORT_PICK).toContain('@cls_xp')
  })

  for (const distance of [-5, 1]) {
    it(`distance ${distance} moves only the picked half; the other lug is untouched`, () => {
      const base = h.run({ features: BASE_FEATURES })
      const before = chamferHalves(h.part(base, PART) as PartView)
      const r = h.run(withMove([REPORT_PICK], distance))
      const res = h.res(r, MOVE)
      expect(res.status, String(res.exception ?? '')).toBe('ok')
      expect((res.failed_faces as string[] | undefined) ?? []).toEqual([])
      const after = chamferHalves(h.part(r, PART) as PartView)
      expect(after).toHaveLength(2)
      // The -x half keeps its place and its centroid.
      expect(after[0].centroid[0]).toBeLessThan(0)
      for (let i = 0; i < 3; i++) expect(after[0].centroid[i]).toBeCloseTo(before[0].centroid[i], 6)
      expect(planeOffset(after[0].centroid)).toBeCloseTo(0, 6)
      // The +x half sits on the moved plane.
      expect(after[1].centroid[0]).toBeGreaterThan(0)
      expect(planeOffset(after[1].centroid)).toBeCloseTo(distance, 6)
      // Only the +x lug changed: the volume change is the +x lug's slab alone.
      // The lug is 20 long in x; the slab between the two chamfer positions is
      // a prism whose section is the strip of the triangle-capped edge region.
      const dv = volumeAt(r, MOVE) - volumeAt(base, CHAMFER)
      expect(Math.sign(dv)).toBe(Math.sign(distance))
      // Both lugs moving would double the change; cap it at one lug's share.
      const oneLugMax = 20 * Math.abs(distance) * (7.3 * Math.SQRT2 + Math.abs(distance) * 2)
      expect(Math.abs(dv)).toBeLessThan(oneLugMax)
      expect(Math.abs(dv)).toBeGreaterThan(0)
      // The handle is on the moved face.
      const handle = res.handle as { anchor?: number[] } | undefined
      if (handle?.anchor === undefined) throw new Error('no handle anchor')
      expect(planeOffset(handle.anchor)).toBeCloseTo(distance, 6)
    })
  }

  it('both halves picked move together, both ways', () => {
    const base = h.run({ features: BASE_FEATURES })
    const queries = chamferHalves(h.part(base, PART) as PartView).map((f) => f.query)
    for (const distance of [-2, 1]) {
      const r = h.run(withMove(queries, distance))
      const res = h.res(r, MOVE)
      expect(res.status, String(res.exception ?? '')).toBe('ok')
      const after = chamferHalves(h.part(r, PART) as PartView)
      expect(after).toHaveLength(2)
      for (const half of after) expect(planeOffset(half.centroid)).toBeCloseTo(distance, 6)
    }
  })

  it('the lug volumes: a -5 move removes exactly what one lug loses', () => {
    // Moving each half alone and both together: the pair's change is the sum
    // of the two lone changes, so neither lone move leaked into the other lug.
    const base = h.run({ features: BASE_FEATURES })
    const halves = chamferHalves(h.part(base, PART) as PartView)
    const v0 = volumeAt(base, CHAMFER)
    const dv = (picks: string[]): number => {
      const r = h.run(withMove(picks, -5))
      expect(h.res(r, MOVE).status, String(h.res(r, MOVE).exception ?? '')).toBe('ok')
      return volumeAt(r, MOVE) - v0
    }
    const left = dv([halves[0].query])
    const right = dv([halves[1].query])
    const both = dv(halves.map((f) => f.query))
    expect(left).toBeLessThan(0)
    expect(right).toBeLessThan(0)
    expect(left + right).toBeCloseTo(both, 6)
  })

  // The two lug tops are the plan's "equal-height bosses with coplanar tops
  // that do not touch": a lone top pick moves that lug only, both ways.
  for (const distance of [-3, 2]) {
    it(`a lone lug top moves by ${distance}; the other lug's top stays`, () => {
      const base = h.run({ features: BASE_FEATURES })
      const tops = faces(h.part(base, PART) as PartView)
        .filter((f) => Math.abs(f.normal[1] - 1) < 1e-6 && Math.abs(f.centroid[1] - 30) < 1e-6)
        .sort((a, b) => a.centroid[0] - b.centroid[0])
      expect(tops).toHaveLength(2)
      const r = h.run(withMove([tops[1].query], distance))
      const res = h.res(r, MOVE)
      expect(res.status, String(res.exception ?? '')).toBe('ok')
      const after = faces(h.part(r, PART) as PartView).filter((f) => Math.abs(f.normal[1] - 1) < 1e-6 && f.centroid[1] > 20)
      expect(after.filter((f) => f.centroid[0] < 0).map((f) => f.centroid[1])).toEqual([expect.closeTo(30, 6)])
      expect(after.filter((f) => f.centroid[0] > 0).map((f) => f.centroid[1])).toEqual([expect.closeTo(30 + distance, 6)])
    })
  }

  it('a refusal names no id, carries one prefix, and keeps the drag arrow', () => {
    // A pick whose own neighbourhood holds two faces of one surface is still
    // refused: the block's front face (the U across both lugs) borders both
    // chamfer halves, and growing it would move edges across the split.
    const base = h.run({ features: BASE_FEATURES })
    const front = faces(h.part(base, PART) as PartView)
      .find((f) => Math.abs(f.normal[2] - 1) < 1e-6 && Math.abs(f.centroid[2] - 20) < 1e-6)
    if (front === undefined) throw new Error('no +z front face')
    const r = h.run(withMove([front.query], 1))
    const res = h.res(r, MOVE)
    expect(res.status, String(res.exception ?? '')).toBe('partial')
    expect(res.failed_faces).toEqual([front.query])
    const text = String(res.exception ?? '')
    expect(text).toContain('two faces on one surface')
    expect(text.match(/move_face:/g)).toHaveLength(1)
    expect(text).not.toContain('?')
    expect(leakedIds(text)).toEqual([])
    const handle = res.handle as { anchor?: number[]; direction?: number[] } | undefined
    expect(handle, 'a refused move keeps its drag arrow').toBeDefined()
  })
})
