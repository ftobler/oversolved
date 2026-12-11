// @vitest-environment node
//
// The HLR helper pinned against stock OCCT and against the body it projected.
//
// The helper re-walks the same `HLRBRep_Data` the stock `HLRBRep_HLRToShape`
// compounds come from, so the total visible and hidden 2D length must agree.
// It also names every piece's source in the consumer's canonical order; a
// source that does not land on a body edge or face is a mapping bug, not a
// reason to fall back to a position. The polygonal route must track the exact
// one within the mesh tolerance on a cylinder.

import { beforeAll, describe, expect, it } from 'vitest'
import { DisposeScope, withTransientScope } from '../disposeScope'
import { setSketchSolver, resetSketchSolver } from '../../features/sketch'
import { SharedHarness } from '../sharedHarness'
import { projectShapes, type HlrRaw } from '../hlr'
import { sourceTableForBody } from '../../drawing/sourceTables'
import type { OccModule, OccShape } from '../occTypes'
import type { PartResult } from '../../../types/cad'
import { HLR_VISIBLE } from '../../drawing/types'
import { FRAMES, installProjectionKernel, oc, plateWithHole, solveBytes } from '../../drawing/__tests__/projectTestUtils'

const V = HLR_VISIBLE

/** The 2D parameter block one segment reads, by curve kind. */
function segmentParams(raw: HlrRaw, index: number): Float64Array {
  const start = raw.segParamStart[index]
  const end = raw.segParamStart[index + 1]
  if (start === undefined || end === undefined || end < start || end > raw.params.length) {
    throw new Error(`HLR: segment ${index} has a malformed parameter range`)
  }
  return raw.params.subarray(start, end)
}

/** The projected length of one segment, for the reference-parity assertion. */
function segmentLength(raw: HlrRaw, index: number): number {
  const p = segmentParams(raw, index)
  switch (raw.segCurve[index]) {
    case 0:
      // line (x0, y0, x1, y1)
      return Math.hypot(p[2] - p[0], p[3] - p[1])
    case 1:
      // circle arc (cx, cy, r, a0, a1)
      return Math.abs(p[4] - p[3]) * p[2]
    case 2: {
      // ellipse arc (cx, cy, a, b, rot, t0, t1), sampled.
      const [cx, cy, a, b, rot, t0, t1] = p
      const n = 64
      let length = 0
      let prev: [number, number] | null = null
      for (let k = 0; k <= n; k++) {
        const t = t0 + ((t1 - t0) * k) / n
        const x = a * Math.cos(t)
        const y = b * Math.sin(t)
        const at: [number, number] = [cx + x * Math.cos(rot) - y * Math.sin(rot), cy + x * Math.sin(rot) + y * Math.cos(rot)]
        if (prev !== null) length += Math.hypot(at[0] - prev[0], at[1] - prev[1])
        prev = at
      }
      return length
    }
    case 3: {
      // polyline (n, x0, y0, ...)
      const n = Math.floor(p[0])
      let length = 0
      for (let k = 1; k < n; k++) {
        const x0 = p[1 + (k - 1) * 2]
        const y0 = p[2 + (k - 1) * 2]
        const x1 = p[1 + k * 2]
        const y1 = p[2 + k * 2]
        length += Math.hypot(x1 - x0, y1 - y0)
      }
      return length
    }
    default:
      throw new Error(`HLR: segment ${index} has unknown curve kind ${raw.segCurve[index]}`)
  }
}

/** One raw projection on a scope that dies with the call (the arrays are copies). */
function rawProject(shapes: OccShape[], frame: typeof FRAMES.front, opts: Parameters<typeof projectShapes>[4]): HlrRaw {
  return withTransientScope((scope) => projectShapes(oc!, scope, shapes, frame, opts))
}

function totalLength(raw: HlrRaw, visible: boolean): number {
  let sum = 0
  for (let i = 0; i < raw.segClass.length; i++) {
    if (((raw.segClass[i] & V) !== 0) !== visible) continue
    sum += segmentLength(raw, i)
  }
  return sum
}

/** Sum every edge's exact 3D length in a compound (the stock reference read). */
function compoundLength(ocm: OccModule, scope: DisposeScope, shape: OccShape): number {
  const E = ocm.TopAbs_ShapeEnum
  const exp = scope.track(new ocm.TopExp_Explorer_2(shape, E.TopAbs_EDGE, E.TopAbs_SHAPE))
  let sum = 0
  const props = scope.track(new ocm.GProp_GProps_1())
  for (; exp.More(); exp.Next()) {
    const edge = scope.track(ocm.TopoDS.Edge_1(exp.Current()))
    ocm.BRepGProp.LinearProperties(edge, props, false, false)
    sum += props.Mass()
  }
  return sum
}

/** The stock `HLRBRep_HLRToShape` totals for one frame. */
function referenceTotals(shape: OccShape, frame: { origin: number[]; dir: number[]; x_dir: number[] }): { visible: number; hidden: number } {
  const ocm = oc as OccModule
  return (() => {
    const scope = new DisposeScope()
    try {
      const toViewer = frame.dir.map((v) => -v)
      const ax2 = scope.track(new ocm.gp_Ax2_2(
        scope.track(new ocm.gp_Pnt_3(frame.origin[0], frame.origin[1], frame.origin[2])),
        scope.track(new ocm.gp_Dir_5(toViewer[0], toViewer[1], toViewer[2])),
        scope.track(new ocm.gp_Dir_5(frame.x_dir[0], frame.x_dir[1], frame.x_dir[2])),
      ))
      const algo = scope.track(new ocm.HLRBRep_Algo_1())
      algo.Add_2(shape, 0)
      const projector = scope.track(new ocm.HLRAlgo_Projector_2(ax2))
      algo.Projector_1(projector)
      algo.Update()
      algo.Hide_1()
      const handle = scope.track(new ocm.Handle_HLRBRep_Algo_2(algo))
      const toShape = scope.track(new ocm.HLRBRep_HLRToShape(handle))
      const visible = compoundLength(ocm, scope, toShape.VCompound_1())
        + compoundLength(ocm, scope, toShape.Rg1LineVCompound_1())
        + compoundLength(ocm, scope, toShape.RgNLineVCompound_1())
        + compoundLength(ocm, scope, toShape.OutLineVCompound_1())
      const hidden = compoundLength(ocm, scope, toShape.HCompound_1())
        + compoundLength(ocm, scope, toShape.Rg1LineHCompound_1())
        + compoundLength(ocm, scope, toShape.RgNLineHCompound_1())
        + compoundLength(ocm, scope, toShape.OutLineHCompound_1())
      return { visible, hidden }
    } finally {
      scope.dispose()
    }
  })()
}

describe.skipIf(!oc || !solveBytes)('OversolvedHlr against stock OCCT (real)', () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
    installProjectionKernel()
  })

  function builtPlate(): { body: OccShape; part: PartResult } {
    const response = h.run(plateWithHole(10))
    const state = response._build_state
    const last = state.feature_order[state.feature_order.length - 1]
    const store = state.checkpoints[last].body_store_snapshot as Record<string, { id: string; shape: unknown }>
    const part = (response.bodies as Record<string, PartResult>)['body_ex1']
    const shape = store['body_ex1'].shape
    if (shape == null) throw new Error('the plate body has no shape')
    return { body: h.table.get<OccShape>(shape as never), part }
  }

  it('total visible and hidden length equals the reference compounds (box-hole, exact)', () => {
    const { body } = builtPlate()
    const raw = rawProject([body], FRAMES.front, {
      algo: 'exact', hidden: true, smooth: true, sewn: true, outline: true,
    })
    const ref = referenceTotals(body, FRAMES.front)
    expect(totalLength(raw, true)).toBeCloseTo(ref.visible, 9)
    expect(totalLength(raw, false)).toBeCloseTo(ref.hidden, 9)
  })

  it('poly stays within 1e-3 relative of exact on the cylinder', () => {
    const response = h.run({
      features: [
        { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_top', entities: [{ id: 'c1', kind: 'circle' }], initial: { c1: [0, 0, 5] }, constraints: [] },
        { id: 'ex1', kind: 'extrude', extrude: { sketch: '$sk1', distance: 20, direction: 'normal', operation: 'new' } },
      ],
    })
    const state = response._build_state
    const last = state.feature_order[state.feature_order.length - 1]
    const store = state.checkpoints[last].body_store_snapshot as Record<string, { shape: unknown }>
    const body = h.table.get<OccShape>(store['body_ex1'].shape as never)
    const opts = { hidden: true, smooth: true, sewn: true, outline: true }
    // Front: the axis lies in the view plane, so silhouettes exist.
    const exact = rawProject([body], FRAMES.front, { ...opts, algo: 'exact' })
    const poly = rawProject([body], FRAMES.front, { ...opts, algo: 'poly' })
    const a = totalLength(exact, true)
    const b = totalLength(poly, true)
    expect(a).toBeGreaterThan(0)
    expect(Math.abs(a - b) / a).toBeLessThan(1e-3)
  })

  it('every segment source maps to a body element', () => {
    const { body, part } = builtPlate()
    const scope = new DisposeScope()
    try {
      const table = sourceTableForBody(oc!, scope, body, { ...part, id: 'body_ex1' }, 0)
      const raw = projectShapes(oc!, scope, [body], FRAMES.front, {
        algo: 'exact', hidden: true, smooth: true, sewn: true, outline: true,
      })
      expect(raw.segClass.length).toBeGreaterThan(0)
      for (let i = 0; i < raw.segClass.length; i++) {
        const source = raw.segSource[i]
        if (raw.segSourceKind[i] === 0) {
          const edge = table.edgeByCanon[source]
          expect(edge, `segment ${i}: canonical edge ${source}`).toBeGreaterThanOrEqual(0)
          expect(table.edgeQueries[edge]).toBeTypeOf('string')
        } else {
          const face = table.faceByCanon[source]
          expect(face, `segment ${i}: canonical face ${source}`).toBeGreaterThanOrEqual(0)
          expect(table.faceQueries[face]).toBeTypeOf('string')
        }
        expect(raw.segShape[i]).toBe(0)
      }
    } finally {
      scope.dispose()
    }
  })
})
