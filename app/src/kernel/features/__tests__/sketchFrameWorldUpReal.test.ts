// @vitest-environment node
//
// The world-up sketch-frame rule across real OCC faces: face query sketches and
// on_face planes read with local y world +Y on vertical faces (and the Top
// convention on the +/-Y faces), the user's vertical-vs-horizontal constraint
// case solves only when the pair is aligned vertically, a REVERSED face no
// longer leaks the OCC surface axes through the x/y swap, and a document saved
// before the rule keeps its old frame through the legacy stamp while a new
// sketch on the same face uses the new rule.
//
// Skips when the OCC build or the Rust sketch solver is absent.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadPartDoc } from '@/persistence/docSchema'
import {
  frameToPlaneTransform,
  normalToFrame,
  sketchFrameAxes,
  type Frame3D,
} from '../../types3d'
import { projectSketchToWorld } from '@/utils/geometry/partSnapProjection'
import { DisposeScope } from '../../occ/disposeScope'
import { HandleTable } from '../../occ/handleTable'
import { makeBox, faceNormal } from '../../occ/primitives'
import { computeFacePlane, sortedFacesOf } from '../../occ/faceLoops'
import { Repository } from '../../query'
import { solvePlane } from '../plane'
import type { PartSolid } from '../../types3d'
import {
  oc,
  solveBytes,
  extrudeTestHarness,
  rectSketchSk,
  extrudeSpec,
} from '../extrudeRealSupport'
import type { BuildResponse } from '../../builder'

type Dict = Record<string, unknown>

interface FaceMesh {
  face_data?: Array<{ centroid: number[]; normal: number[]; surface_type?: string }>
  face_queries?: string[]
}

interface PartOut {
  mesh?: FaceMesh
}

function closeTo(actual: number[], expected: number[], digits = 9): void {
  expect(actual.length).toBe(expected.length)
  for (let i = 0; i < actual.length; i++) {
    expect(actual[i]).toBeCloseTo(expected[i], digits)
  }
}

function boxFeatures(): Dict[] {
  return [
    rectSketchSk('sk1', 10, 10),
    extrudeSpec('sk1', 'ex1', { distance: 10, operation: 'new' }),
  ]
}

function boxResult(h: ReturnType<typeof extrudeTestHarness>): BuildResponse {
  const result = h.run({ features: boxFeatures() })
  expect(h.res(result, 'ex1').status).toBe('ok')
  return result
}

function boxFaces(result: BuildResponse): Array<{ query: string; normal: number[]; centroid: number[] }> {
  const mesh = hPartMesh(result)
  const out: Array<{ query: string; normal: number[]; centroid: number[] }> = []
  for (let i = 0; i < (mesh.face_data?.length ?? 0); i++) {
    const fd = mesh.face_data![i]
    const query = mesh.face_queries?.[i]
    if (query === undefined || fd.surface_type !== 'flatface') continue
    out.push({ query, normal: fd.normal, centroid: fd.centroid })
  }
  return out
}

function hPartMesh(result: BuildResponse): FaceMesh {
  const parts = (result.bodies as Record<string, PartOut>) ?? {}
  const part = Object.values(parts)[0]
  if (!part?.mesh) throw new Error('box mesh missing')
  return part.mesh
}

function rotationOf(result: Dict): { rotation: number[]; origin: number[] } {
  const pt = result.plane_transform as { rotation: number[]; origin: number[] } | undefined
  if (pt === undefined) throw new Error(`sketch did not resolve: ${String(result.exception ?? result.status)}`)
  return pt
}

describe.skipIf(!oc || !solveBytes)('world-up sketch frames (real OCC)', () => {
  const h = extrudeTestHarness()
  let base: BuildResponse

  beforeAll(() => {
    base = boxResult(h)
  })

  it('gives face query sketches the world-up axes on every box face', () => {
    const faces = boxFaces(base)
    expect(faces.length).toBe(6)
    for (const face of faces) {
      const sk = {
        id: 'sk2', kind: 'sketch', plane: face.query,
        entities: [], constraints: [],
      }
      const result = h.run({ features: [...boxFeatures(), sk] })
      const res = h.res(result, 'sk2')
      expect(res.status, `face ${JSON.stringify(face.normal)}: ${String(res.exception ?? '')}`)
        .not.toBe('exception')
      const pt = rotationOf(res)
      const expected = sketchFrameAxes(face.normal as [number, number, number])
      closeTo(pt.rotation.slice(0, 3), expected.x_axis)
      closeTo(pt.rotation.slice(3, 6), expected.y_axis)
      closeTo(pt.rotation.slice(6, 9), face.normal)
      if (Math.abs(face.normal[1]) < 0.9) {
        expect(pt.rotation[4], `face ${JSON.stringify(face.normal)} local y up`).toBeCloseTo(1, 9)
      }
    }
  })

  it('gives an on_face plane (and a sketch on it) the same world-up axes', () => {
    const side = boxFaces(base).filter(f => Math.abs(f.normal[0]) > 0.9)
    expect(side).toHaveLength(2)
    for (const face of side) {
      const features: Dict[] = [
        ...boxFeatures(),
        { id: 'pl1', kind: 'plane', definition: { mode: 'on_face', face: face.query } },
        { id: 'sk2', kind: 'sketch', plane: '@pl1', entities: [], constraints: [] },
      ]
      const result = h.run({ features })
      const planeRes = h.res(result, 'pl1')
      expect(planeRes.status).not.toBe('exception')
      const plane = planeRes.plane as { x_axis: number[]; y_axis: number[]; normal: number[] }
      const expected = sketchFrameAxes(face.normal as [number, number, number])
      closeTo(plane.x_axis, expected.x_axis)
      closeTo(plane.y_axis, expected.y_axis)
      closeTo(plane.normal, face.normal)
      const sketchPt = rotationOf(h.res(result, 'sk2'))
      closeTo(sketchPt.rotation.slice(0, 3), expected.x_axis)
      closeTo(sketchPt.rotation.slice(3, 6), expected.y_axis)
      expect(sketchPt.rotation[4]).toBeCloseTo(1, 9)
    }
  })

  it('solves a circle above a projected point when constrained vertical and fails horizontal', () => {
    const side = boxFaces(base).find(f => f.normal[0] > 0.9)
    expect(side).toBeDefined()
    const normal = side!.normal as [number, number, number]
    const frame = sketchFrameAxes(normal)
    // The face centroid sits at (10, 5, 5); the document origin projects to
    // local (5, -5) in the world-up frame. Above it by 10 local y is world +Y.
    const initial = {
      p: [5, -5],
      c: [5, 5, 2],
    }
    const makeSketch = (align: 'vertical' | 'horizontal'): Dict => ({
      id: 'sk2', kind: 'sketch', plane: side!.query,
      entities: [{ id: 'p', kind: 'point' }, { id: 'c', kind: 'circle' }],
      initial,
      constraints: [
        { id: 'proj', kind: 'projection', target: '$p', source: '@builtin_origin' },
        { id: 'dia', kind: 'diameter', target: '$c', value: 4 },
        { id: 'gap', kind: 'point_distance_y', a: '$pxy', b: '$ccenter', value: 10, sign: 1 },
        { id: 'align', kind: align, a: '$pxy', b: '$ccenter' },
      ],
    })
    const vertical = h.run({ features: [...boxFeatures(), makeSketch('vertical')] })
    const vres = h.res(vertical, 'sk2')
    expect(vres.status, String(vres.exception ?? vres.solver_warning ?? '')).toBe('fully_constrained')
    const vgeom = vres.geometry as Record<string, number[]>
    const vpt = rotationOf(vres)
    const pWorld = projectSketchToWorld([vgeom.p[0], vgeom.p[1]], vpt)
    const cWorld = projectSketchToWorld([vgeom.c[0], vgeom.c[1]], vpt)
    expect(pWorld[1]).toBeCloseTo(0, 6)
    expect(cWorld[1] - pWorld[1]).toBeCloseTo(10, 6)
    closeTo(vpt.rotation.slice(0, 3), frame.x_axis, 6)
    closeTo(vpt.rotation.slice(3, 6), frame.y_axis, 6)

    const horizontal = h.run({ features: [...boxFeatures(), makeSketch('horizontal')] })
    const hres = h.res(horizontal, 'sk2')
    expect(hres.status).not.toBe('fully_constrained')
    expect(['overconstrained', 'exception']).toContain(hres.status)
  }, 120_000)

  it('keeps the world-up axes on a REVERSED face instead of swapping the OCC surface axes', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const box = makeBox(oc!, scope, 10, 10, 10)
      const faces = sortedFacesOf(oc!, scope, box)
      const partStore: Record<string, PartSolid> = {
        body_feat: {
          id: 'body_feat',
          created_by: 'feat',
          modified_by: [],
          shape: table.register(box, 'feat'),
          sketch_id: 'sk',
          brep_diff: null,
          profile_queries: [],
        },
      }
      const reversedValue = oc!.TopAbs_Orientation.TopAbs_REVERSED.value
      let reversedCount = 0
      for (let i = 0; i < faces.length; i++) {
        const face = faces[i]
        const oriented = (face as unknown as { Orientation_1(): { value: number } }).Orientation_1().value
        if (oriented === reversedValue) reversedCount++
        const normal = faceNormal(oc!, scope, face)
        const repo = new Repository()
        const res = solvePlane(
          oc!, scope, table,
          { id: `pl${i}`, kind: 'plane', definition: { mode: 'on_face', face: `@body_feat/face/${i}` } },
          repo, partStore,
        )
        const expected = sketchFrameAxes(normal as [number, number, number])
        closeTo(res.plane.x_axis, expected.x_axis, 6)
        closeTo(res.plane.y_axis, expected.y_axis, 6)
        closeTo(res.plane.normal, normal, 6)
        // A saved slash-face plane keeps the pre-world-up raw OCC axes (with
        // the REVERSED x/y swap), so the legacy stamp preserves its geometry.
        const raw = computeFacePlane(oc!, scope, face)
        const reversed = oriented === reversedValue
        const oldAxes = reversed
          ? { x_axis: raw.y_axis, y_axis: raw.x_axis }
          : { x_axis: raw.x_axis, y_axis: raw.y_axis }
        const legacyRes = solvePlane(
          oc!, scope, table,
          {
            id: `plLegacy${i}`, kind: 'plane', frame_rule: 'legacy',
            definition: { mode: 'on_face', face: `@body_feat/face/${i}` },
          },
          new Repository(), partStore,
        )
        closeTo(legacyRes.plane.x_axis, oldAxes.x_axis, 6)
        closeTo(legacyRes.plane.y_axis, oldAxes.y_axis, 6)
        closeTo(legacyRes.plane.normal, normal, 6)
      }
      expect(reversedCount).toBeGreaterThan(0)
    } finally {
      scope.dispose()
    }
  }, 120_000)

  it('migrates a saved face sketch to the legacy stamp and preserves its world vertices', () => {
    const side = boxFaces(base).find(f => f.normal[0] > 0.9)!
    const oldAxes = normalToFrame(side.normal as [number, number, number])
    const legacyFrame: Frame3D = {
      origin: side.centroid as [number, number, number],
      x_axis: oldAxes.x_axis,
      y_axis: oldAxes.y_axis,
      normal: side.normal as [number, number, number],
    }
    const faceSketch: Dict = {
      id: 'sk2', kind: 'sketch', plane: side.query,
      entities: [{ id: 'l1', kind: 'line' }],
      initial: { l1: [1, 2, 6, 5] },
      constraints: [],
    }
    const loaded = loadPartDoc({
      version: 11,
      kind: 'part',
      features: [...boxFeatures(), faceSketch],
    })
    expect(loaded.ok, !loaded.ok ? JSON.stringify(loaded.error) : '').toBe(true)
    if (!loaded.ok) return
    const doc = loaded.doc as { features: Dict[] }
    expect(doc.features[2].frame_rule).toBe('legacy')

    const legacyRun = h.run({ features: doc.features })
    const lres = h.res(legacyRun, 'sk2')
    expect(lres.status, String(lres.exception ?? '')).not.toBe('exception')
    const lpt = rotationOf(lres)
    closeTo(lpt.rotation.slice(0, 3), legacyFrame.x_axis)
    closeTo(lpt.rotation.slice(3, 6), legacyFrame.y_axis)
    const lgeom = lres.geometry as Record<string, number[]>
    const legacyPt = frameToPlaneTransform(legacyFrame)
    const oldStart = projectSketchToWorld([1, 2], legacyPt)
    const oldEnd = projectSketchToWorld([6, 5], legacyPt)
    const gotStart = projectSketchToWorld([lgeom.l1[0], lgeom.l1[1]], lpt)
    const gotEnd = projectSketchToWorld([lgeom.l1[2], lgeom.l1[3]], lpt)
    closeTo(gotStart, oldStart, 6)
    closeTo(gotEnd, oldEnd, 6)

    // A new sketch on the same face query, with no stamp, uses the new rule
    // and places the same local line at a different world pose.
    const newSketch: Dict = {
      id: 'sk3', kind: 'sketch', plane: side.query,
      entities: [{ id: 'l1', kind: 'line' }],
      initial: { l1: [1, 2, 6, 5] },
      constraints: [],
    }
    const newRun = h.run({ features: [...doc.features, newSketch] })
    const nres = h.res(newRun, 'sk3')
    expect(nres.status, String(nres.exception ?? '')).not.toBe('exception')
    const npt = rotationOf(nres)
    const newAxes = sketchFrameAxes(side.normal as [number, number, number])
    closeTo(npt.rotation.slice(0, 3), newAxes.x_axis)
    closeTo(npt.rotation.slice(3, 6), newAxes.y_axis)
    const ngeom = nres.geometry as Record<string, number[]>
    const newStart = projectSketchToWorld([ngeom.l1[0], ngeom.l1[1]], npt)
    expect(Math.hypot(...newStart.map((v: number, i: number) => v - oldStart[i]))).toBeGreaterThan(1)
  }, 120_000)

  it('keeps a legacy sketch on an on_face plane on old axes and a new one on world-up', () => {
    const side = boxFaces(base).find(f => f.normal[0] > 0.9)!
    const oldAxes = normalToFrame(side.normal as [number, number, number])
    const newAxes = sketchFrameAxes(side.normal as [number, number, number])
    const plane = { id: 'pl1', kind: 'plane', definition: { mode: 'on_face', face: side.query } }
    const faceSketch: Dict = { id: 'sk2', kind: 'sketch', plane: '@pl1', entities: [], constraints: [] }
    const loaded = loadPartDoc({
      version: 11,
      kind: 'part',
      features: [...boxFeatures(), plane, faceSketch],
    })
    expect(loaded.ok, !loaded.ok ? JSON.stringify(loaded.error) : '').toBe(true)
    if (!loaded.ok) return
    const doc = loaded.doc as { features: Dict[] }
    expect(doc.features[3].frame_rule).toBe('legacy')

    const legacyRun = h.run({ features: doc.features })
    const legacyPt = rotationOf(h.res(legacyRun, 'sk2'))
    closeTo(legacyPt.rotation.slice(0, 3), oldAxes.x_axis)
    closeTo(legacyPt.rotation.slice(3, 6), oldAxes.y_axis)

    const newSketch: Dict = { id: 'sk3', kind: 'sketch', plane: '@pl1', entities: [], constraints: [] }
    const newRun = h.run({ features: [...doc.features, newSketch] })
    const newPt = rotationOf(h.res(newRun, 'sk3'))
    closeTo(newPt.rotation.slice(0, 3), newAxes.x_axis)
    closeTo(newPt.rotation.slice(3, 6), newAxes.y_axis)
    expect(Math.abs(newAxes.y_axis[1] - oldAxes.y_axis[1])).toBeGreaterThan(0.5)
  }, 120_000)
})
