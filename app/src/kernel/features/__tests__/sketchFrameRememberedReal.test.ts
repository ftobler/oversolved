// @vitest-environment node
//
// A face sketch keeps the frame it resolved while the face source is gone: an
// upstream suppression (and a rollback past the box) leaves the app-side frame
// rule on the last top-face frame, never the identity frame. The kernel is
// right to fail the sketch; only the sketch's frame must not follow it.
//
// Skips when the OCC build or the Rust sketch solver is absent.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { type BuildResponse } from '../../builder'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { sketchFrame } from '@/utils/geometry/sketchFrame'

const oc = await loadOcc()
const solveBytes = loadSolver()

type Dict = Record<string, unknown>

interface FaceMesh {
  face_data?: { centroid: number[]; normal: number[]; surface_type?: string }[]
  face_queries?: string[]
}

function rectSketch(): Dict {
  return {
    id: 'sk1',
    kind: 'sketch',
    plane: '@builtin_plane_front',
    entities: [
      { id: 'bottom', kind: 'line' },
      { id: 'right', kind: 'line' },
      { id: 'top', kind: 'line' },
      { id: 'left', kind: 'line' },
    ],
    initial: {
      bottom: [0, 0, 10, 0],
      right: [10, 0, 10, 10],
      top: [10, 10, 0, 10],
      left: [0, 10, 0, 0],
    },
    constraints: [
      { id: 'c1', kind: 'coincident', a: { entity: 'bottom', point: 'end' }, b: { entity: 'right', point: 'start' } },
      { id: 'c2', kind: 'coincident', a: { entity: 'right', point: 'end' }, b: { entity: 'top', point: 'start' } },
      { id: 'c3', kind: 'coincident', a: { entity: 'top', point: 'end' }, b: { entity: 'left', point: 'start' } },
      { id: 'c4', kind: 'coincident', a: { entity: 'left', point: 'end' }, b: { entity: 'bottom', point: 'start' } },
      { id: 'c5', kind: 'horizontal', target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal', target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical', target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical', target: { entity: 'left' } },
      { id: 'c9', kind: 'length', target: { entity: 'bottom' }, value: 10 },
      { id: 'c10', kind: 'length', target: { entity: 'left' }, value: 10 },
    ],
  }
}

function extrude(suppressed = false): Dict {
  return {
    id: 'ex1',
    kind: 'extrude',
    extrude: { sketch: ['$sk1'], distance: 5, operation: 'new' },
    ...(suppressed ? { suppressed: true } : {}),
  }
}

function topFace(r: BuildResponse): { query: string; z: number } | null {
  const parts = (r.bodies as Record<string, { mesh?: FaceMesh }>) ?? {}
  for (const part of Object.values(parts)) {
    const mesh = part.mesh
    if (!mesh?.face_data) continue
    for (let i = 0; i < mesh.face_data.length; i++) {
      const face = mesh.face_data[i]
      if (face.surface_type !== 'flatface' || face.normal[2] <= 0.9) continue
      const query = mesh.face_queries?.[i]
      if (query) return { query, z: face.centroid[2] }
    }
  }
  return null
}

describe.skipIf(!oc || !solveBytes)('a face sketch keeps its frame when the face source is gone', () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })

  function buildWithFaceSketch(): { face: { query: string; z: number }; frame: Record<string, unknown> } {
    const r0 = h.run({ features: [rectSketch(), extrude()] })
    const face = topFace(r0)
    expect(face).not.toBeNull()

    const sk2: Dict = { id: 'sk2', kind: 'sketch', plane: face!.query, entities: [], constraints: [] }
    const spec = { features: [rectSketch(), extrude(), sk2] }
    const r1 = h.run(spec)
    const res = (r1.result as Record<string, Dict>).sk2 ?? {}
    expect(res.status).not.toBe('exception')
    expect(res.plane_transform).toBeDefined()
    return { face: face!, frame: res as Record<string, unknown> }
  }

  it('a suppressed box fails the sketch, and the remembered top-face frame still places it', () => {
    const { face, frame } = buildWithFaceSketch()
    const pt = frame.plane_transform as { rotation: number[]; origin: number[] }
    expect(Math.abs(pt.origin[2] - face.z)).toBeLessThan(1e-3)
    expect(pt.rotation[8]).toBeGreaterThan(0.9)  // normal +Z

    const sk2: Dict = { id: 'sk2', kind: 'sketch', plane: face.query, entities: [], constraints: [] }
    const r2 = h.run({ features: [rectSketch(), extrude(true), sk2] })
    const failed = (r2.result as Record<string, Dict>).sk2 ?? {}
    expect(failed.status).toBe('exception')
    expect(failed.plane_transform).toBeUndefined()

    const resolved = sketchFrame(
      undefined,
      { plane_transform: pt, originLocal: frame.originLocal as [number, number] | undefined },
      face.query,
    )
    expect(resolved?.plane_transform).toEqual(pt)
    expect(resolved?.plane_transform.origin).not.toEqual([0, 0, 0])
  })

  it('a rollback past the box drops the result, and the frame is still known', () => {
    const { face, frame } = buildWithFaceSketch()
    const sk2: Dict = { id: 'sk2', kind: 'sketch', plane: face.query, entities: [], constraints: [] }
    const rolled = h.run({ features: [rectSketch(), extrude(), sk2] }, { rollbackPosition: 1 })

    // The solver does not solve beyond the bar, so there is no result to carry a
    // frame; this is the case frame memory exists for.
    expect((rolled.result as Record<string, Dict>).sk2).toBeUndefined()
    const resolved = sketchFrame(
      undefined,
      {
        plane_transform: frame.plane_transform as { rotation: number[]; origin: number[] },
        originLocal: frame.originLocal as [number, number] | undefined,
      },
      face.query,
    )
    expect(resolved?.plane_transform).toEqual(frame.plane_transform)
  })
})
