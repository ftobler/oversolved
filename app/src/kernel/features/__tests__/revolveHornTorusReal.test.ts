// @vitest-environment node
//
// bugreports/20261214_1502_non_manifold.md: the report's second revolve sweeps
// a filleted cap around one of its own edges. The fillet arc touched the axis
// with a 1.3e-13 gap, so OCC built an analytic torus with a near-zero inner
// radius (major 0.5000000000001315, minor 0.5) that was BRepCheck-invalid,
// integrated to area 0, lost 0.094 mm3, and made the fuse with part 1 refuse.
// Snapping the axis to exact arc tangency makes the revolve sound again; the
// Pappus guard keeps any future recurrence a named refusal.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { DisposeScope } from '../../occ/disposeScope'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { volumeOf } from '../../occ/booleans'
import { shapeIsValid } from '../../occ/cleanup/guard'
import { faceArea, faceSurfaceType } from '../../occ/primitives'
import { revolveProfileWithLineage } from '../../occ/prismLineage'
import { loadPartDoc } from '@/persistence/docSchema'
import type { BuildResponse } from '../../builder'
import type { OccShape } from '../../occ/occTypes'
import type { PartSolid } from '../../types3d'
import type { LoopEdge } from '../../profileLoops'
import type { PlaneLike } from '../shared/planes'
import fixture from './fixtures/revolve_fuse_loss.json'

const oc = await loadOcc()
const solveBytes = loadSolver()

type Dict = Record<string, unknown>

const REVOLVE = 'KHkeUPuFJXmUr2p0MdjBdSs8'
const PART = 'body_ex1'
const PART2 = 'body_' + REVOLVE

const PART1_VOLUME = 41.1906765
// Pappus volume of the report profile: a 3 x 3 square with the corner on the
// axis filleted r 0.5, swept 90 degrees. Its first moment is the square's 13.5
// minus the removed corner's (5/48 - pi/32).
const HORN_VOLUME = (Math.PI / 2) * (13.5 - 5 / 48 + Math.PI / 32)
// Pappus surface area of the same fillet arc swept 90 degrees.
const FILLET_AREA = 0.5 * (Math.PI / 2) * (Math.PI / 4 - 0.5)

function clone(): Dict {
  // The fixture is a version-9 report document: open it through the loader so
  // its face sketches get the legacy frame stamp they were authored under.
  const loaded = loadPartDoc(JSON.parse(JSON.stringify(fixture)))
  if (!loaded.ok) throw new Error(`fixture refused: ${loaded.error.field} ${loaded.error.message}`)
  return loaded.doc as Dict
}

function newVariant(): Dict {
  const doc = clone()
  const last = (doc.features as Dict[]).find((f) => f.id === REVOLVE)!
  last.revolve = { ...(last.revolve as Dict), operation: 'new' }
  return doc
}

function unionVariant(): Dict {
  const doc = newVariant()
  ;(doc.features as Dict[]).push({
    id: 'bo_u',
    kind: 'boolean',
    boolean: { operation: 'union', target: '@' + PART, tools: ['@' + PART2] },
  })
  return doc
}

function checkpointStore(result: BuildResponse, checkpointId: string): Record<string, PartSolid> {
  return result._build_state!.checkpoints[checkpointId].body_store_snapshot as Record<string, PartSolid>
}

function volumeOfPart(
  h: SharedHarness,
  result: BuildResponse,
  checkpointId: string,
  partId: string,
): number {
  const part = checkpointStore(result, checkpointId)[partId]
  const scope = new DisposeScope()
  try {
    return volumeOf(oc!, scope, h.table.get<OccShape>(part.shape!))
  } finally {
    scope.dispose()
  }
}

function explored(scope: DisposeScope, shape: OccShape, kind: object): OccShape[] {
  const out: OccShape[] = []
  const exp = scope.track(new oc!.TopExp_Explorer_2(shape, kind as never, oc!.TopAbs_ShapeEnum.TopAbs_SHAPE))
  for (; exp.More(); exp.Next()) out.push(scope.track(exp.Current()))
  return out
}

function facesOf(scope: DisposeScope, shape: OccShape): OccShape[] {
  return explored(scope, shape, oc!.TopAbs_ShapeEnum.TopAbs_FACE).map((raw) =>
    scope.track(oc!.TopoDS.Face_1(raw)))
}

describe.skipIf(!oc || !solveBytes)('the report horn torus revolve (real OCC)', () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    if (solveBytes) { resetSketchSolver(); setSketchSolver(solveBytes) }
  })

  it('builds part 2 sound at the Pappus volume and fillet area', { timeout: 120_000 }, () => {
    const result = h.run(newVariant())
    expect(result.result[REVOLVE]).toMatchObject({ status: 'ok' })
    expect(volumeOfPart(h, result, REVOLVE, PART2)).toBeCloseTo(HORN_VOLUME, 4)
    expect(volumeOfPart(h, result, REVOLVE, PART)).toBeCloseTo(PART1_VOLUME, 4)

    const scope = new DisposeScope()
    try {
      const store = checkpointStore(result, REVOLVE)
      const part2 = h.table.get<OccShape>(store[PART2].shape!)
      expect(shapeIsValid(oc!, scope, part2)).toBe(true)
      const faces = facesOf(scope, part2)
      const filletFaces = faces.filter((face) => {
        const kind = faceSurfaceType(oc!, scope, face)
        return kind !== 'flatface' && kind !== 'cylinderface'
      })
      expect(filletFaces).toHaveLength(1)
      expect(faceArea(oc!, scope, filletFaces[0])).toBeCloseTo(FILLET_AREA, 4)
    } finally {
      scope.dispose()
    }
  })

  it('unions parts 1 and 2 into one part at the exact law', { timeout: 120_000 }, () => {
    const result = h.run(unionVariant())
    expect(result.result.bo_u).toMatchObject({ status: 'ok' })
    const store = checkpointStore(result, 'bo_u')
    expect(Object.keys(store)).toEqual([PART])
    expect(volumeOfPart(h, result, 'bo_u', PART)).toBeCloseTo(PART1_VOLUME + HORN_VOLUME, 4)
  })

  it('builds the fixture add variant and merges it into part 1', { timeout: 120_000 }, () => {
    const result = h.run(clone())
    expect(result.result[REVOLVE]).toMatchObject({ status: 'ok' })
    const store = checkpointStore(result, REVOLVE)
    expect(Object.keys(store)).toEqual([PART])
    expect(volumeOfPart(h, result, REVOLVE, PART)).toBeCloseTo(PART1_VOLUME + HORN_VOLUME, 4)
  })

  it('builds the sketch-path control at its Pappus volume', { timeout: 120_000 }, () => {
    const scope = new DisposeScope()
    try {
      const plane: PlaneLike = {
        origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1],
      }
      // Rectangle [0,3] x [0,3], corner at (3,0) filleted r 0.5; the axis is
      // the bottom edge y=0 and the arc is tangent to it at (2.5,0).
      const control = (delta: number): LoopEdge[] => [
        { id: 'bottom', kind: 'line', start: [0, 0], end: [2.5, delta] },
        {
          id: 'fillet', kind: 'arc', center: [2.5, 0.5 + delta], radius: 0.5,
          angle_start_deg: 270, angle_end_deg: 360, ccw: true,
          start: [2.5, delta], end: [3, 0.5 + delta],
        },
        { id: 'right', kind: 'line', start: [3, 0.5 + delta], end: [3, 3 + delta] },
        { id: 'top', kind: 'line', start: [3, 3 + delta], end: [0, 3 + delta] },
        { id: 'left', kind: 'line', start: [0, 3 + delta], end: [0, 0] },
      ] as unknown as LoopEdge[]
      for (const delta of [0, 1e-10]) {
        const lineage = revolveProfileWithLineage(
          oc!, scope, [control(delta)], plane, [0, 0, 0], [1, 0, 0], 90, 'skHorn', 'revHorn',
        )
        const solid = scope.track(lineage.solid)
        expect(shapeIsValid(oc!, scope, solid)).toBe(true)
        expect(volumeOf(oc!, scope, solid)).toBeCloseTo(HORN_VOLUME, 4)
        const filletFaces = facesOf(scope, solid).filter((face) => {
          const kind = faceSurfaceType(oc!, scope, face)
          return kind !== 'flatface' && kind !== 'cylinderface'
        })
        expect(filletFaces).toHaveLength(1)
        expect(faceArea(oc!, scope, filletFaces[0])).toBeCloseTo(FILLET_AREA, 4)
      }
    } finally {
      scope.dispose()
    }
  })
})
