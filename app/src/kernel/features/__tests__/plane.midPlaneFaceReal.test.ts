// @vitest-environment node
//
// The real-OCC gate for `mid_plane` over live body faces (features/plane.ts):
// a 10 x 20 x 30 box extruded from Front, with the plane's two refs taken from
// its bottom and top face queries. The result sits at z = 15 with the bottom
// face's outward normal, a sketch on it solves, and a depth change to 50 moves
// the plane to z = 25, so the face refs stay live rather than baking a frame.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect } from 'vitest'
import { makeAncestryQuery } from '../../query'
import {
  oc, solveBytes, extrudeTestHarness, rectSketchSk, extrudeSpec, assertMeshBbox,
} from '../extrudeRealSupport'
import type { BuildResponse } from '../../builder'

function rectBoxSpec(extrudeId: string, depth: number) {
  return { features: [rectSketchSk('sk1', 10, 20), extrudeSpec('sk1', extrudeId, { distance: depth })] }
}

describe.skipIf(!oc || !solveBytes)('solvePlane mid_plane over body faces (real OCC)', () => {
  const h = extrudeTestHarness()

  /** The bottom and top face queries of the box `h.run` just built from
   *  `rectBoxSpec`, as the ancestry spellings a `select` face pick stores. */
  function faceQueries(result: BuildResponse, extrudeId: string): { plane: string; plane2: string } {
    const partId = `body_${extrudeId}`
    const mesh = h.part(result, partId).mesh as
      | { face_data?: Array<{ normal: number[]; surface_type?: string }> }
      | undefined
    const faces = mesh?.face_data ?? []
    const bottom = faces.findIndex(f => f.normal[2] < -0.9 && f.surface_type === 'flatface')
    const top = faces.findIndex(f => f.normal[2] > 0.9 && f.surface_type === 'flatface')
    expect(bottom, 'the box has a -Z face').toBeGreaterThanOrEqual(0)
    expect(top, 'the box has a +Z face').toBeGreaterThanOrEqual(0)
    const query = (index: number) =>
      makeAncestryQuery([`@${partId}/face${index}`, `@${extrudeId}`, `@${partId}`], 'flatface')
    return { plane: query(bottom), plane2: query(top) }
  }

  /** Two builds: one for the face indices, one with the mid plane and a sketch
   *  carried on it, so the plane's refs resolve against a settled body. */
  function midBuild(depth: number) {
    const base = h.run(rectBoxSpec('ex1', depth))
    expect(h.res(base, 'ex1').status).toBe('ok')
    const refs = faceQueries(base, 'ex1')
    const result = h.run({
      features: [
        rectSketchSk('sk1', 10, 20),
        extrudeSpec('sk1', 'ex1', { distance: depth }),
        { id: 'plMid', kind: 'plane', definition: { mode: 'mid_plane', ...refs } },
        rectSketchSk('skMid', 4, 4, '@plMid'),
        {
          id: 'exMid', kind: 'extrude',
          extrude: { sketch: '@skMid', distance: 5, direction: 'normal', operation: 'new' },
        },
      ],
    })
    return { result, frame: h.res(result, 'plMid').plane as Record<string, number[]> | undefined }
  }

  it('puts the mid plane at half the box depth and carries a sketch on it', () => {
    const { result, frame } = midBuild(30)
    expect(h.res(result, 'plMid').status).toBe('ok')
    expect(frame, 'the plane solved to a frame').toBeDefined()
    expect(frame!.origin[2]).toBeCloseTo(15, 6)
    // A is the bottom face, so its outward -Z direction is the result's normal.
    expect(frame!.normal[2]).toBeCloseTo(-1, 6)
    // The rectangle fixture keeps its two free translations, which is a warning,
    // not a refusal; the extrude on it is what proves the sketch really sits in
    // the mid plane's frame.
    expect(h.res(result, 'skMid').status).toBe('underconstrained')
    expect(h.res(result, 'exMid').status).toBe('ok')
    const mesh = h.part(result, 'body_exMid').mesh as Record<string, unknown> | undefined
    expect(mesh).toBeDefined()
    if (mesh) assertMeshBbox(mesh, [1, 5], [6, 10], [10, 15])
  }, 240_000)

  it('follows the extrude depth, so the face refs stay live', () => {
    const { frame } = midBuild(50)
    expect(frame, 'the plane solved to a frame').toBeDefined()
    expect(frame!.origin[2]).toBeCloseTo(25, 6)
    expect(frame!.normal[2]).toBeCloseTo(-1, 6)
  }, 240_000)
})
