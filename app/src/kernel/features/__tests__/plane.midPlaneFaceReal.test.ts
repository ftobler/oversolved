// @vitest-environment node
//
// The real-OCC gate for `mid_plane` over live body faces (features/plane.ts):
// a 10 x 20 x 30 box extruded from Front, with the plane's two refs taken from
// its bottom and top face queries. The result sits at z = 15 with the bottom
// face's outward normal, a sketch on it solves, and editing that same document's
// extrude distance to 50 moves the plane to z = 25 while the stored refs stay
// the same strings, so a face ref follows an upstream edit instead of baking a
// frame.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { applySetExtrudeField } from '@/utils/yamlMutations/featureDefs'
import { makeAncestryQuery } from '../../query'
import {
  oc, solveBytes, extrudeTestHarness, rectSketchSk, extrudeSpec, assertMeshBbox,
} from '../extrudeRealSupport'
import type { BuildResponse } from '../../builder'

type MidSpec = { features: Record<string, unknown>[] }
type MidRefs = { plane: string; plane2: string }

function rectBoxSpec(extrudeId: string, depth: number) {
  return { features: [rectSketchSk('sk1', 10, 20), extrudeSpec('sk1', extrudeId, { distance: depth })] }
}

function midSpec(depth: number, refs: MidRefs): MidSpec {
  return {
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
  }
}

/** The two refs the document stores on its mid plane, read back from the
 *  feature so a test can compare them across an edit. */
function storedRefs(spec: MidSpec): MidRefs {
  const feature = spec.features.find(entry => entry.id === 'plMid') as
    | { definition?: MidRefs }
    | undefined
  expect(feature?.definition, 'the mid plane feature is in the document').toBeDefined()
  return { plane: feature!.definition!.plane, plane2: feature!.definition!.plane2 }
}

describe.skipIf(!oc || !solveBytes)('solvePlane mid_plane over body faces (real OCC)', () => {
  const h = extrudeTestHarness()

  /** The bottom and top face queries of the box `h.run` just built from
   *  `rectBoxSpec`, as the ancestry spellings a `select` face pick stores. */
  function faceQueries(result: BuildResponse, extrudeId: string): MidRefs {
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

  function midFrame(result: BuildResponse): Record<string, number[]> | undefined {
    return h.res(result, 'plMid').plane as Record<string, number[]> | undefined
  }

  /** Two builds: one for the face indices, one with the mid plane and a sketch
   *  carried on it, so the plane's refs resolve against a settled body. */
  function midBuild(depth: number): { spec: MidSpec; result: BuildResponse; frame: Record<string, number[]> | undefined } {
    const base = h.run(rectBoxSpec('ex1', depth))
    expect(h.res(base, 'ex1').status).toBe('ok')
    const spec = midSpec(depth, faceQueries(base, 'ex1'))
    const result = h.run(spec)
    return { spec, result, frame: midFrame(result) }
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
    // The world-up frame gives the -Z mid plane x=-X and y=+Y, so the 4x4
    // rectangle sits at y 10..14 from the face centroid's y=10 origin.
    if (mesh) assertMeshBbox(mesh, [1, 5], [10, 14], [10, 15])
  }, 240_000)

  it('follows an extrude depth edit on the same document, keeping its stored refs', () => {
    const { spec, frame: at30 } = midBuild(30)
    expect(at30!.origin[2]).toBeCloseTo(15, 6)
    const refs = storedRefs(spec)

    // The user edit the depth-30 test documented: the same document, one field
    // changed. The face queries must not be recomputed, or the test would prove
    // nothing about a stored ref staying live.
    applySetExtrudeField(spec as unknown as PartDoc, 'ex1', 'distance', 50)
    expect(storedRefs(spec), 'the depth edit leaves the plane refs untouched').toEqual(refs)

    const second = h.run(spec)
    expect(h.res(second, 'plMid').status).toBe('ok')
    const at50 = midFrame(second)
    expect(at50!.origin[2]).toBeCloseTo(25, 6)
    // The same two faces, now 50 apart, give the same frame at half the new gap.
    for (const key of ['x_axis', 'y_axis', 'normal'] as const) {
      at50![key].forEach((value, index) => expect(value).toBeCloseTo(at30![key][index], 6))
    }
  }, 240_000)
})
