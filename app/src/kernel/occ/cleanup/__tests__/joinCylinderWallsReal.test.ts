// @vitest-environment node
//
// The wall join on its own, against the real kernel: which walls it takes, that
// nothing but the wall changes, and what it says about the faces it folds. The
// documents a user builds are in features/__tests__/boreThroughCurvedWallReal.

import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import { loadOcc } from '../../loadOcc'
import { DisposeScope } from '../../disposeScope'
import { booleanWithDiff, booleanWithDiffMany, booleanWithHistory, countSolids, shapeIsValid, toolsThatShaped } from '../../booleans'
import { emptyShapeNames } from '../../partNames'
import { faceSurfaceFrame, makeBoxAt, makeCylinder, type Vec3 } from '../../primitives'
import { surfaceAreaOf, volumeOf } from '../../volume'
import { composeOriginThroughClean } from '../compose'
import { faceEdges, facesOf } from '../faceBoundary'
import { joinCylinderWalls } from '../joinCylinderWalls'
import { runCleanup } from '../pipeline'
import { booleanPlan, JOIN_WALLS } from '../presets'
import { cleanWithHistory } from '../unifySameDomain'
import type { OccModule, OccShape, OccSubShape } from '../../occTypes'

const loaded = await loadOcc()

describe.skipIf(!loaded)('joining the walls of a bore (real OCC)', () => {
  const oc = loaded as OccModule
  let scope: DisposeScope
  beforeEach(() => { scope = new DisposeScope() })
  afterEach(() => { scope.dispose() })

  const cylinder = (at: Vec3, axis: Vec3, r: number, height: number): OccShape =>
    scope.track(makeCylinder(oc, scope, at, axis, r, height))
  const cut = (a: OccShape, b: OccShape): OccShape => scope.track(booleanWithDiff(oc, scope, a, b, 'cut').shape)
  const fuse = (a: OccShape, b: OccShape): OccShape => scope.track(booleanWithDiff(oc, scope, a, b, 'fuse').shape)

  // An r48 roller along y.
  const roller = (): OccShape => cylinder([0, -20, 0], [0, 1, 0], 48, 40)
  // A tube of bore 3 standing on it, its axis along z at (0, y).
  const tube = (y = 0, outer = 6.5): OccShape =>
    cut(cylinder([0, y, 40], [0, 0, 1], outer, 9), cylinder([0, y, 39], [0, 0, 1], 3, 12))
  const bore = (y = 0, r = 3, z = 39): OccShape => cylinder([0, y, z], [0, 0, 1], r, 120)

  // The raw cut merged by the kernel alone, as the pass gets it.
  function merged(part: OccShape, tool: OccShape) {
    const raw = booleanWithHistory(oc, scope, part, tool, 'cut')
    scope.track(raw.shape)
    const clean = cleanWithHistory(oc, scope, raw.shape)
    return {
      shape: scope.track(clean.shape),
      origin: composeOriginThroughClean(oc, scope, raw.faceOrigin, clean.history, clean.shape),
    }
  }

  const wallsOf = (shape: OccShape, r = 3): OccSubShape[] =>
    facesOf(oc, scope, shape).filter((face) => Math.abs((faceSurfaceFrame(oc, scope, face)?.radius ?? 0) - r) < 1e-6)
  const area = (faces: OccShape[]): number => faces.reduce((sum, face) => sum + surfaceAreaOf(oc, scope, face), 0)

  it('joins the pair the merge leaves and touches no other face', () => {
    const { shape } = merged(fuse(roller(), tube()), bore())
    const before = wallsOf(shape)
    expect(before, 'the kernel still leaves two').toHaveLength(2)
    const result = joinCylinderWalls(oc, scope, shape)
    expect(result.changed).toBe(true)
    const after = wallsOf(result.shape)
    expect(after).toHaveLength(1)
    expect(faceEdges(oc, scope, after[0])).toHaveLength(3)
    expect(area(after)).toBeCloseTo(area(before), 3)
    expect(volumeOf(oc, scope, result.shape)).toBeCloseTo(volumeOf(oc, scope, shape), 4)
    expect(shapeIsValid(oc, scope, result.shape)).toBe(true)
    expect(countSolids(oc, scope, result.shape)).toBe(1)
    // Two rims and a seam stand where two rims, a joint and two seams stood.
    const edges = (s: OccShape): number => faceEdges(oc, scope, s).length
    expect(edges(result.shape)).toBe(edges(shape) - 2)
    expect(facesOf(oc, scope, result.shape)).toHaveLength(facesOf(oc, scope, shape).length - 1)
  })

  it('gives the joined face one origin, the existing part\'s, whichever comes first', () => {
    const { shape, origin } = merged(fuse(roller(), tube()), bore())
    expect(wallsOf(shape).map((wall) => origin.find((o) => o.output.IsSame(wall))!.fromTool).sort()).toEqual([false, true])
    const { history, shape: joined } = joinCylinderWalls(oc, scope, shape)
    const [wall] = wallsOf(joined)
    for (const order of [origin, [...origin].reverse()]) {
      const composed = composeOriginThroughClean(oc, scope, order, history!, joined)
      expect(composed).toHaveLength(facesOf(oc, scope, joined).length)
      const own = composed.filter((o) => o.output.IsSame(wall))
      expect(own).toHaveLength(1)
      expect(own[0].fromTool).toBe(false)
      // The tool's wall is still found through the face it went into.
      expect(own[0].folded).toHaveLength(1)
    }
  })

  it('leaves one name per face and none for the joint', () => {
    const { shape } = merged(fuse(roller(), tube()), bore())
    const names = emptyShapeNames()
    facesOf(oc, scope, shape).forEach((face, i) => names.faceNames.set(face, `f${i}`))
    faceEdges(oc, scope, shape).forEach((edge, i) => names.edgeNames.set(edge, `e${i}`))
    const result = runCleanup(oc, scope, { shape, names }, booleanPlan({ unifyFaces: true }))
    expect(result.passes.at(-1)).toEqual({ name: JOIN_WALLS, status: 'adopted' })
    const faces = facesOf(oc, scope, result.shape)
    const edges = faceEdges(oc, scope, result.shape)
    expect(result.names!.faceNames.size).toBe(faces.length)
    expect(result.names!.edgeNames.size).toBe(edges.length)
    expect(faces.every((face) => result.names!.faceNames.has(face))).toBe(true)
    expect(edges.every((edge) => result.names!.edgeNames.has(edge))).toBe(true)
  })

  it('joins several bores at once', () => {
    const part = fuse(fuse(roller(), tube(-10)), tube(10))
    const raw = merged(merged(part, bore(-10)).shape, bore(10))
    expect(wallsOf(raw.shape)).toHaveLength(4)
    const result = joinCylinderWalls(oc, scope, raw.shape)
    expect(wallsOf(result.shape)).toHaveLength(2)
    expect(shapeIsValid(oc, scope, result.shape)).toBe(true)
  })

  it('still counts a tool whose whole wall went into an existing one', () => {
    // Through bores: each leaves its wall and nothing else. The third misses.
    const part = fuse(fuse(roller(), tube(-10)), tube(10))
    const through = (y: number): OccShape => bore(y, 3, -60)
    const tools = [through(-10), through(10), through(60)]
    const { shape, faceOrigin } = booleanWithDiffMany(oc, scope, part, tools, 'cut')
    scope.track(shape)
    expect(wallsOf(shape)).toHaveLength(2)
    expect(faceOrigin.some((o) => o.fromTool)).toBe(false)
    expect([...toolsThatShaped(oc, scope, tools, faceOrigin)].sort()).toEqual([0, 1])
  })

  it('joins three walls in a row', () => {
    // A tube on the roller's top and one under it, on one axis: the roller's
    // bore has a free curve at both ends.
    const under = cut(cylinder([0, 0, -49], [0, 0, 1], 6.5, 9), cylinder([0, 0, -50], [0, 0, 1], 3, 12))
    const { shape } = merged(fuse(fuse(roller(), tube()), under), bore(0, 3, -55))
    const before = wallsOf(shape)
    const result = joinCylinderWalls(oc, scope, shape)
    const after = wallsOf(result.shape)
    expect(before).toHaveLength(3)
    expect(after).toHaveLength(1)
    expect(area(after)).toBeCloseTo(6 * Math.PI * 98, 2)
    expect(shapeIsValid(oc, scope, result.shape)).toBe(true)
  })

  it('keeps an opening in the wall', () => {
    // A cross bore through the tube, clear of both ends and of the seam at +x.
    const { shape } = merged(fuse(roller(), tube()), bore())
    const crossed = scope.track(booleanWithHistory(oc, scope, shape, cylinder([0, 0, 45], [0, 1, 0], 0.4, 20), 'cut').shape)
    const before = wallsOf(crossed)
    expect(before).toHaveLength(2)
    const result = joinCylinderWalls(oc, scope, crossed)
    const after = wallsOf(result.shape)
    expect(after).toHaveLength(1)
    expect(area(after)).toBeCloseTo(area(before), 3)
    expect(shapeIsValid(oc, scope, result.shape)).toBe(true)
  })

  it('joins the outside of a shaft too', () => {
    // Two pins end to end, straight from the fuse. The merge would fold this
    // circle too; the pass goes by the walls, not by the kind of curve.
    const pin = (z: number): OccShape => cylinder([0, 0, z], [0, 0, 1], 3, 30)
    const shape = scope.track(booleanWithHistory(oc, scope, pin(0), pin(30), 'fuse').shape)
    expect(wallsOf(shape)).toHaveLength(2)
    const result = joinCylinderWalls(oc, scope, shape)
    expect(wallsOf(result.shape)).toHaveLength(1)
    expect(facesOf(oc, scope, result.shape)).toHaveLength(3)
    expect(shapeIsValid(oc, scope, result.shape)).toBe(true)
    expect(volumeOf(oc, scope, result.shape)).toBeCloseTo(540 * Math.PI, 3)
  })

  it('leaves a pin and a bore that only touch along the curve apart', () => {
    // The roller cut to the pin above: the pin's wall faces out, the tube's in,
    // and the free curve where they meet is an edge of four faces.
    const { shape: bored } = merged(roller(), cylinder([0, 0, 0], [0, 0, 1], 3, 60))
    const pin = scope.track(booleanWithHistory(oc, scope, cylinder([0, 0, 0], [0, 0, 1], 3, 60), roller(), 'cut').shape)
    const both = scope.track(booleanWithHistory(oc, scope, bored, pin, 'fuse').shape)
    expect(wallsOf(both)).toHaveLength(2)
    expect(joinCylinderWalls(oc, scope, both).changed).toBe(false)
  })

  it('leaves another radius and a wall that is cut open alone', () => {
    const narrow = merged(fuse(roller(), tube()), bore(0, 2.5)).shape
    expect(joinCylinderWalls(oc, scope, narrow).changed).toBe(false)
    const slotted = cut(fuse(roller(), tube()), scope.track(makeBoxAt(oc, scope, [0, -1, 30], 60, 2, 30)))
    const open = merged(slotted, bore()).shape
    const result = joinCylinderWalls(oc, scope, open)
    expect(result.changed).toBe(false)
  })

  it('is left out of a plan that keeps faces apart', () => {
    const { shape } = merged(fuse(roller(), tube()), bore())
    const result = runCleanup(oc, scope, { shape }, booleanPlan({ unifyFaces: false }))
    expect(result.passes.map((pass) => pass.name)).not.toContain(JOIN_WALLS)
    expect(wallsOf(result.shape)).toHaveLength(2)
  })
})
