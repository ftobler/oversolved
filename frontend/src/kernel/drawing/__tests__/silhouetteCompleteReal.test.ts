// @vitest-environment node
//
// The seam-coincident silhouette fix, measured on the real kernel. A periodic
// face's seam can be the very curve HLR reports as its outline; R7 drops the
// seam, so that piece used to vanish. It is relabelled as the owning face's
// outline when the face meets the viewer edge-on, and the tests below hold the
// result to the analytic sphere silhouette and to the no-false-radial-line
// proof for the four periodic surfaces.

import { beforeAll, describe, expect, it } from 'vitest'
import { setSketchSolver, resetSketchSolver } from '../../features/sketch'
import { projectViews } from '../projectViews'
import { decodeDvp, type DvpProjection, type DvpSegment } from '../dvpCodec'
import type { ViewFrame } from '../types'
import { FRAMES, fixtureSpecs, installProjectionKernel, oc, solveBytes } from './projectTestUtils'

const RADIUS = 5

function segmentLength(segment: DvpSegment): number {
  const p = segment.params
  switch (segment.curve) {
    case 0:
      return Math.hypot(p[2] - p[0], p[3] - p[1])
    case 1:
      return Math.abs(p[4] - p[3]) * p[2]
    case 2: {
      // An ellipse arc has no elementary length; sample it finely enough for
      // this fixture set, which only reaches the torus through a polyline.
      const steps = 256
      let total = 0
      let previous: [number, number] | null = null
      for (let i = 0; i <= steps; i++) {
        const t = p[5] + (p[6] - p[5]) * i / steps
        const x = p[0] + Math.cos(t) * p[2] * Math.cos(p[4]) - Math.sin(t) * p[3] * Math.sin(p[4])
        const y = p[1] + Math.cos(t) * p[2] * Math.sin(p[4]) + Math.sin(t) * p[3] * Math.cos(p[4])
        if (previous !== null) total += Math.hypot(x - previous[0], y - previous[1])
        previous = [x, y]
      }
      return total
    }
    case 3: {
      const count = Math.round(p[0])
      let total = 0
      for (let i = 1; i < count; i++) {
        total += Math.hypot(p[1 + i * 2] - p[1 + (i - 1) * 2], p[2 + i * 2] - p[2 + (i - 1) * 2])
      }
      return total
    }
    default:
      return 0
  }
}

function visibleLength(projection: DvpProjection): number {
  return projection.segments
    .filter(segment => (segment.cls & 0x01) !== 0)
    .reduce((sum, segment) => sum + segmentLength(segment), 0)
}

function frameOf(view: 'front' | 'top' | 'right' | 'iso', algo: 'exact' | 'poly' = 'exact'): ViewFrame {
  return { ...FRAMES[view], algo }
}

async function project(spec: Record<string, unknown>, view: 'front' | 'top' | 'right' | 'iso', algo: 'exact' | 'poly' = 'exact'): Promise<DvpProjection> {
  const result = await projectViews(spec, undefined, [frameOf(view, algo)], [], 1)
  expect(result, `${view}: OCC is unavailable`).not.toBeNull()
  return decodeDvp(result!.projections[0])
}

describe.skipIf(!oc || !solveBytes)('seam-coincident silhouette (real OCC)', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
    installProjectionKernel()
  })

  it('draws a sphere silhouette as the full analytic circle in every named view', async () => {
    const { spec } = (await fixtureSpecs())['revolve-sphere']
    for (const view of ['front', 'top', 'right', 'iso'] as const) {
      const projection = await project(spec, view)
      expect(visibleLength(projection), `${view}: a sphere's outline is the full great circle`).toBeCloseTo(2 * Math.PI * RADIUS, 6)
    }
  })

  it('draws both cut spheres as full circles in every named view', async () => {
    const { spec } = (await fixtureSpecs())['cut-spheres']
    const expected: Record<'front' | 'top' | 'right' | 'iso', number> = {
      // The two spheres sit side by side on X. The right view looks along X, so
      // the near sphere hides the far one and only one circle shows.
      front: 4 * Math.PI * RADIUS,
      top: 4 * Math.PI * RADIUS,
      right: 2 * Math.PI * RADIUS,
      iso: 4 * Math.PI * RADIUS,
    }
    for (const view of ['front', 'top', 'right', 'iso'] as const) {
      const result = await projectViews(spec, undefined, [frameOf(view)], [], 1)
      expect(result!.notes, `${view}: the relabel must leave no lost-line note`).toEqual([])
      expect(visibleLength(decodeDvp(result!.projections[0])), `${view}: both sphere outlines`).toBeCloseTo(expected[view], 6)
    }
  })

  it('restores the cylinder and cone front silhouette', async () => {
    const fixtures = await fixtureSpecs()
    for (const name of ['cylinder', 'revolve-cone'] as const) {
      const { spec } = fixtures[name]
      const exact = await project(spec, 'front', 'exact')
      const poly = await project(spec, 'front', 'poly')
      // The exact arcs are never shorter than the polygonal chords; the dropped
      // seam used to make the exact run shorter by a whole silhouette line.
      expect(visibleLength(exact), `${name}: the exact outline is complete`).toBeGreaterThanOrEqual(visibleLength(poly) - 1e-6)
    }
  })

  it('adds no false radial line to an axial view', async () => {
    const fixtures = await fixtureSpecs()
    for (const name of ['cylinder', 'revolve-cone', 'revolve-sphere', 'revolve-torus'] as const) {
      const projection = await project(fixtures[name].spec, 'top')
      const lines = projection.segments.filter(segment => (segment.cls & 0x01) !== 0 && segment.curve === 0)
      expect(lines.length, `${name}: the axial view has no seam line across the face`).toBe(0)
    }
  })

  it('restores a torus seam that is its axial outer circle', async () => {
    const projection = await project((await fixtureSpecs())['revolve-torus'].spec, 'top')
    // The torus is R=5, r=2 about Y; the v seam is the outer equator circle,
    // which is the projected outer outline in the axial view.
    const outer = projection.segments.find((segment) =>
      (segment.cls & 0x01) !== 0
      && segment.sourceKind === 1
      && segment.curve === 1
      && Math.abs(segment.params[2] - 7) < 1e-6)
    expect(outer, 'the torus outer equator is drawn from its owning face').toBeDefined()
  })

  it('pins the torus front meridian seam as an OCCT hidden-seam limit', async () => {
    // Accepted limitation: in the side view HLR reports the u=0 meridian seam
    // as one hidden piece even though its right half is the outer silhouette.
    // A hidden seam is never relabelled (it would draw the visible half
    // dashed), so the stadium's right lobe stops at x=5 instead of R+r=7. A
    // helper that splits the classification replaces this test deliberately.
    const projection = await project((await fixtureSpecs())['revolve-torus'].spec, 'front')
    let maxX = -Infinity
    for (const segment of projection.segments) {
      const p = segment.params
      if (segment.curve === 0) maxX = Math.max(maxX, p[0], p[2])
      else if (segment.curve === 1) maxX = Math.max(maxX, p[0] + p[2])
      else if (segment.curve === 3) {
        for (let i = 0; i < Math.round(p[0]); i++) maxX = Math.max(maxX, p[1 + i * 2])
      }
    }
    expect(maxX).toBeCloseTo(5, 6)
  })
})
