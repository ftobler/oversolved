// @vitest-environment node
//
// Copy sites and render-mesh determinism. A derive leaf copies cached source
// solids through `transformCopyWithMapping`, and a checkpoint restore copies a
// live body through `copyShape`. Both copies must keep the exact face geometry
// (BRepGProp area and the face surface facts) so a derived body is stable, and
// the render mesh must depend only on that B-rep, never on a triangulation some
// other solver left on the shape: a restored copy carries no triangulation, so
// a finer mesh surviving the incremental mesher would make its fresh render
// differ from the reused one and break the mesh-reuse provenance proof.
//
// Skips when OCC is not installed.

import { describe, it, expect } from 'vitest'
import { loadOcc } from '../loadOcc'
import { DisposeScope } from '../disposeScope'
import { HandleTable, type OccHandle } from '../handleTable'
import { makeBox, makeCone, makeCylinder, faceArea } from '../primitives'
import { readFaceFacts } from '../faceFacts'
import { copyShape, makeScaleTrsf } from '../transforms'
import { transformCopyWithMapping } from '../transformLineage'
import { solidToMesh } from '../tessellation'
import { firstMeshDifference } from '../../builderMeshReuse'
import type { OccModule, OccShape } from '../occTypes'

const oc = await loadOcc()

function faceSignature(occ2: OccModule, scope: DisposeScope, shape: OccShape) {
  const facts = readFaceFacts(occ2, shape)
  const exp = scope.track(new occ2.TopExp_Explorer_2(shape, occ2.TopAbs_ShapeEnum.TopAbs_FACE, occ2.TopAbs_ShapeEnum.TopAbs_SHAPE))
  const rows: { area: number; fact: (typeof facts)[number] }[] = []
  for (let i = 0; exp.More(); exp.Next(), i++) {
    const face = scope.track(occ2.TopoDS.Face_1(exp.Current()))
    rows.push({ area: faceArea(occ2, scope, face), fact: facts[i] })
  }
  return rows
}

function triangleCounts(occ2: OccModule, scope: DisposeScope, shape: OccShape): number[] {
  const out: number[] = []
  const exp = scope.track(new occ2.TopExp_Explorer_2(shape, occ2.TopAbs_ShapeEnum.TopAbs_FACE, occ2.TopAbs_ShapeEnum.TopAbs_SHAPE))
  for (; exp.More(); exp.Next()) {
    const face = scope.track(occ2.TopoDS.Face_1(exp.Current()))
    const loc = scope.track(new occ2.TopLoc_Location_1())
    const handle = scope.track(occ2.BRep_Tool.Triangulation(face, loc, 0))
    if (handle.IsNull()) {
      out.push(0)
      continue
    }
    out.push(handle.get()?.NbTriangles() ?? 0)
  }
  return out
}

describe.skipIf(!oc)('copy sites preserve geometry and render tessellation (real OCC)', () => {
  it('keeps face areas, surface facts and fresh meshes identical across every copy site', () => {
    const occ2 = oc as OccModule
    const scope = new DisposeScope()
    const table = new HandleTable()
    const register = (shape: OccShape): OccHandle => table.register(shape)
    try {
      const cases: Array<[string, OccShape]> = [
        ['cylinder', makeCylinder(occ2, scope, [0, 0, 0], [0, 0, 1], 5, 10)],
        ['cone', makeCone(occ2, scope, [0, 0, 0], [0, 0, 1], 5, 2, 10)],
      ]
      for (const [name, shape] of cases) {
        const source = register(shape)
        const sourceShape = table.get<OccShape>(source)
        const sourceSig = faceSignature(occ2, scope, sourceShape)
        const noTris = sourceSig.map(() => 0)
        const baseline = solidToMesh(occ2, table, source) as unknown as Record<string, unknown>
        expect(triangleCounts(occ2, scope, sourceShape).every((n) => n > 0), name).toBe(true)

        // Site 1: copyShape of the source (the derive source cache copy), taken
        // from a shape that already carries the render triangulation.
        const cacheCopyShape = copyShape(occ2, scope, sourceShape)
        expect(triangleCounts(occ2, scope, cacheCopyShape), name).toEqual(noTris)
        const cacheCopy = register(cacheCopyShape)
        const cacheSig = faceSignature(occ2, scope, cacheCopyShape)
        expect(cacheSig, name).toEqual(sourceSig)
        const cacheMesh = solidToMesh(occ2, table, cacheCopy) as unknown as Record<string, unknown>
        expect(firstMeshDifference(baseline, cacheMesh), name).toBeNull()

        // Site 2: transformCopyWithMapping at identity (the derive leaf's copy
        // of the cached source) and its checkpoint restore copy.
        const identity = scope.track(new occ2.gp_Trsf_1())
        const { shape: derivedShape } = transformCopyWithMapping(occ2, scope, cacheCopyShape, identity)
        expect(triangleCounts(occ2, scope, derivedShape), name).toEqual(noTris)
        const derived = register(derivedShape)
        const derivedSig = faceSignature(occ2, scope, derivedShape)
        expect(derivedSig, name).toEqual(sourceSig)
        const derivedMesh = solidToMesh(occ2, table, derived) as unknown as Record<string, unknown>
        expect(firstMeshDifference(baseline, derivedMesh), name).toBeNull()

        const restoredShape = copyShape(occ2, scope, table.get<OccShape>(derived))
        expect(triangleCounts(occ2, scope, restoredShape), name).toEqual(noTris)
        const restored = register(restoredShape)
        const restoredSig = faceSignature(occ2, scope, restoredShape)
        expect(restoredSig, name).toEqual(sourceSig)
        const restoredMesh = solidToMesh(occ2, table, restored) as unknown as Record<string, unknown>
        expect(firstMeshDifference(derivedMesh, restoredMesh), name).toBeNull()

        // Site 3: unit-scale transform (an inch source derived into a mm host)
        // followed by its restore copy.
        const scaledSource = copyShape(occ2, scope, sourceShape)
        const { shape: scaledShape } = transformCopyWithMapping(
          occ2, scope, scaledSource, makeScaleTrsf(occ2, scope, [0, 0, 0], 25.4),
        )
        const scaled = register(scaledShape)
        const scaledSig = faceSignature(occ2, scope, scaledShape)
        scaledSig.forEach((row, i) => {
          expect(row.area, name).toBeCloseTo(sourceSig[i].area * 25.4 * 25.4, 6)
        })
        const scaledMesh = solidToMesh(occ2, table, scaled) as unknown as Record<string, unknown>
        const scaledRestoreShape = copyShape(occ2, scope, table.get<OccShape>(scaled))
        expect(triangleCounts(occ2, scope, scaledRestoreShape), name).toEqual(noTris)
        const scaledRestore = register(scaledRestoreShape)
        expect(faceSignature(occ2, scope, scaledRestoreShape), name).toEqual(scaledSig)
        const scaledRestoreMesh = solidToMesh(occ2, table, scaledRestore) as unknown as Record<string, unknown>
        expect(firstMeshDifference(scaledMesh, scaledRestoreMesh), name).toBeNull()
      }
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  })

  it('ignores a finer triangulation left on a face when rendering the same B-rep copy', () => {
    const occ2 = oc as OccModule
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const shape = makeCylinder(occ2, scope, [0, 0, 0], [0, 0, 1], 5, 10)
      const handle = table.register(copyShape(occ2, scope, shape))
      // A solver sampling mesh (for example representativePoints in
      // defeatureWedge) left at a finer deflection would survive BRepMesh
      // incremental and differ from a copy that dropped its triangulation.
      const exp = scope.track(new occ2.TopExp_Explorer_2(
        table.get<OccShape>(handle), occ2.TopAbs_ShapeEnum.TopAbs_FACE, occ2.TopAbs_ShapeEnum.TopAbs_SHAPE,
      ))
      for (; exp.More(); exp.Next()) {
        const face = scope.track(occ2.TopoDS.Face_1(exp.Current()))
        // Leave a finer triangulation on the face, as a solver sampling mesh
        // would, then check the render still matches a clean copy.
        scope.track(new occ2.BRepMesh_IncrementalMesh_2(face, 0.01, false, 0.3, false))
        const tri = scope.track(occ2.BRep_Tool.Triangulation(face, scope.track(new occ2.TopLoc_Location_1()), 0))
        expect(tri.IsNull()).toBe(false)
      }
      const polluted = solidToMesh(occ2, table, handle) as unknown as Record<string, unknown>

      const cleanCopy = copyShape(occ2, scope, table.get<OccShape>(handle))
      expect(triangleCounts(occ2, scope, cleanCopy)).toEqual([0, 0, 0])
      const cleanHandle = table.register(cleanCopy)
      const clean = solidToMesh(occ2, table, cleanHandle) as unknown as Record<string, unknown>
      expect(firstMeshDifference(polluted, clean)).toBeNull()
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  })

  it('copies a box face-for-face with the same direct area and render mesh', () => {
    const occ2 = oc as OccModule
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const box = makeBox(occ2, scope, 10, 20, 30)
      const handle = table.register(copyShape(occ2, scope, box))
      const render = solidToMesh(occ2, table, handle) as unknown as Record<string, unknown>
      const copyShape2 = copyShape(occ2, scope, table.get<OccShape>(handle))
      expect(faceSignature(occ2, scope, copyShape2)).toEqual(faceSignature(occ2, scope, table.get<OccShape>(handle)))
      const copyHandle = table.register(copyShape2)
      expect(firstMeshDifference(render, solidToMesh(occ2, table, copyHandle))).toBeNull()
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  })
})
