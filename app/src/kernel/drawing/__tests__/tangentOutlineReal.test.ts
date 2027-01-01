// @vitest-environment node
//
// An outline that falls on a tangent edge (real OCC). The reported shape is a
// profile with rounded lip tops, extruded: in the view where the wall meets the
// viewer edge-on, the wall-to-round tangent join IS the body's outline, but HLR
// classes it smooth without the outline bit, so the "tangent edges
// hidden" option dropped it and only the hidden corner behind it was drawn.
//
// Diagnosis on the lip below (2026-12-19), top view: both joins (x = +-5,
// y = 10, along Z) arrived visible + smooth (0b00101) with no outline bit and an
// edge source; the corner edges under them (y = 0) arrived hidden sharp. In the
// right and iso views the same joins are interior tangents (no face edge-on)
// and must stay pure tangents.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { projectViews } from '../projectViews'
import { decodeDvp, type DvpProjection, type DvpSegment } from '../dvpCodec'
import { HLR_OUTLINE, HLR_SEWN, HLR_SMOOTH, HLR_VISIBLE, type ViewFrame } from '../types'
import { FRAMES, extrude, fixtureSpecs, installProjectionKernel, oc, solveBytes } from './projectTestUtils'

const R = 5
const H = 10

/** A block whose top is a half round tangent to both walls. */
function lipSketch(id: string): Record<string, unknown> {
  return {
    id, kind: 'sketch', label: 'Lip', plane: '@builtin_plane_front',
    entities: [
      { id: 'bottom', kind: 'line' }, { id: 'right', kind: 'line' },
      { id: 'top', kind: 'arc' }, { id: 'left', kind: 'line' },
    ],
    initial: {
      bottom: [-R, 0, R, 0], right: [R, 0, R, H], top: [0, H, R, 0, 180], left: [-R, H, -R, 0],
    },
    constraints: [
      { id: 'f1', kind: 'fixed', target: { entity: 'bottom' } },
      { id: 'f2', kind: 'fixed', target: { entity: 'right' } },
      { id: 'f3', kind: 'fixed', target: { entity: 'left' } },
      { id: 'd1', kind: 'diameter', target: { entity: 'top' }, value: 2 * R },
      { id: 'c1', kind: 'coincident', a: { entity: 'top', point: 'start' }, b: { entity: 'right', point: 'end' } },
      { id: 'c2', kind: 'coincident', a: { entity: 'top', point: 'end' }, b: { entity: 'left', point: 'start' } },
    ],
  }
}

const LIP = { features: [lipSketch('sk1'), extrude('sk1', 'ex1', 20)] }

async function project(spec: Record<string, unknown>, frame: ViewFrame): Promise<DvpProjection> {
  const result = await projectViews(spec, undefined, [frame], [], 1)
  expect(result).not.toBeNull()
  return decodeDvp(result!.projections[0]!)
}

/** The edge-sourced pieces drawn from the two wall-to-round joins. */
function joinPieces(projection: DvpProjection): DvpSegment[] {
  return projection.segments.filter((segment) => {
    if (segment.sourceKind !== 0) return false
    const geom = projection.edges[segment.source].geom
    return geom.kind === 'line'
      && Math.abs(Math.abs(geom.start[0]) - R) < 1e-9 && Math.abs(geom.start[1] - H) < 1e-9
      && Math.abs(geom.end[1] - H) < 1e-9 && Math.abs(geom.start[2] - geom.end[2]) > 1
  })
}

/** Edge-sourced smooth pieces the relabel promoted (HLR never outlines an edge source). */
function promoted(projection: DvpProjection): DvpSegment[] {
  return projection.segments.filter((segment) =>
    segment.sourceKind === 0 && (segment.cls & HLR_SMOOTH) !== 0 && (segment.cls & HLR_OUTLINE) !== 0)
}

describeReal('tangent edges on the outline (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  it('marks both lip joins outline in the view where the walls are edge-on', async () => {
    const joins = joinPieces(await project(LIP, FRAMES.top))
    expect(joins.length, 'both joins project in the top view').toBe(2)
    for (const piece of joins) {
      expect(piece.cls & HLR_VISIBLE, 'the join is visible from above').toBe(HLR_VISIBLE)
      expect(piece.cls & HLR_SMOOTH, 'it keeps its smooth bit').toBe(HLR_SMOOTH)
      // Outline beats smooth in `segment_style`, so it draws visible under the
      // TangentEdges::Hidden too (pinned in drawing-core's style tests).
      expect(piece.cls & HLR_OUTLINE, 'the edge-on wall proves an outline').toBe(HLR_OUTLINE)
      expect(piece.cls & HLR_SEWN).toBe(0)
    }
  })

  for (const [name, frame] of [['right', FRAMES.right], ['iso', FRAMES.iso]] as const) {
    it(`keeps the joins pure tangents in the ${name} view`, async () => {
      const projection = await project(LIP, frame)
      const joins = joinPieces(projection)
      expect(joins.length, `a join is seen in the ${name} view`).toBeGreaterThan(0)
      for (const piece of joins) expect(piece.cls & HLR_OUTLINE, 'no face is edge-on there').toBe(0)
      expect(promoted(projection)).toEqual([])
    })
  }

  it('promotes a fillet join only where its wall is edge-on and visible', async () => {
    // The fillet block's r3 round sits on its x = 0, y = 0 vertical edge. Seen
    // from below (viewer at -Y) the join on the x = 0 wall is visible, the
    // wall is edge-on, and the join is the view's left outline at sheet x = 0;
    // the join on the y = 0 floor is seen face-on and stays a pure tangent.
    const { spec } = (await fixtureSpecs())['fillet-block']
    const bottom: ViewFrame = { origin: [0, 0, 0], dir: [0, 1, 0], x_dir: [1, 0, 0] }
    const projection = await project(spec, bottom)
    const pieces = promoted(projection)
    expect(pieces.length, 'exactly the wall-side join is promoted').toBe(1)
    const geom = projection.edges[pieces[0].source].geom
    expect(geom.kind).toBe('line')
    if (geom.kind !== 'line') return
    expect(Math.abs(geom.start[0]) + Math.abs(geom.end[0]), 'the join on the x = 0 wall').toBeLessThan(1e-6)
    expect(pieces[0].params[0]).toBeCloseTo(0, 6)
    expect(pieces[0].params[2]).toBeCloseTo(0, 6)
  })

  it('leaves a fillet blend seen face-on and in iso a pure tangent', async () => {
    const { spec } = (await fixtureSpecs())['fillet-block']
    for (const frame of [FRAMES.front, FRAMES.iso]) {
      expect(promoted(await project(spec, frame))).toEqual([])
    }
  })
})
