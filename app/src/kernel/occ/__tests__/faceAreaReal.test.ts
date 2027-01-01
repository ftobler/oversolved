// @vitest-environment node
//
// `face_data.area` is the exact B-rep area read through BRepGProp, never a
// render-triangle sum. These real-OCC cases pin three things:
//  - the empirical tolerance for the analytic disc/ring classification (the
//    measured worst relative error on this build is 4.3e-16, so the 1e-5
//    relative tolerance leaves ample room while being 2000x tighter than the
//    old 2 percent triangle-sum bound);
//  - the render mesh agrees with a direct per-face `faceArea` read to 1e-9
//    relative, while a slanted-cut cylinder's exact area sits measurably above
//    an independent triangle sum by the chord error;
//  - a real zero-triangle sliver face keeps its slot and its exact area.
//
// Skips when the OCC build is absent (npm run occ:install).

import { describe, it, expect, beforeAll, vi } from 'vitest'
import { loadOcc } from '../loadOcc'
import { DisposeScope } from '../disposeScope'
import { HandleTable, type OccHandle } from '../handleTable'
import { buildBox, buildCylinder, buildExtrudedProfile } from '../shapes'
import {
  faceArea, makeBox, makeBoxAt, makeCylinder,
} from '../primitives'
import { booleanWithDiff } from '../booleans'
import { makeHalfSpaceBox } from '../halfSpace'
import {
  assembleMesh, readShapeFaces, renderFaceRows, solidToMesh,
} from '../tessellation'
import { triangleArea } from '../shapes'
import { shapeToStlBytes } from '../stepIo'
import { sha256HexBytes } from '../../sha256'
import type { OccModule, OccShape } from '../occTypes'
import type { Vec3 } from '../primitives'

const oc = await loadOcc()

/** A cylinder cut obliquely through the top, leaving a partial elliptical rim. */
function obliqueCylinder(occ: OccModule, scope: DisposeScope): OccShape {
  const cylinder = scope.track(new occ.BRepPrimAPI_MakeCylinder_3(
    scope.track(new occ.gp_Ax2_4(
      scope.track(new occ.gp_Pnt_3(0, 0, 0)),
      scope.track(new occ.gp_Dir_5(0, 0, 1)),
    )),
    10,
    20,
  )).Shape()
  const normal: Vec3 = [0, Math.SQRT1_2, Math.SQRT1_2]
  const origin: Vec3 = [0, 0, 14]
  const { shape: tool } = makeHalfSpaceBox(occ, scope, origin, normal, cylinder)
  return booleanWithDiff(occ, scope, cylinder, tool, 'cut').shape
}

describe.skipIf(!oc)('face area is the exact B-rep area (real OCC)', () => {
  let occ: OccModule
  beforeAll(() => {
    if (!oc) throw new Error('unreachable')
    occ = oc
  })

  it('measures the disc and ring GProp error below the chosen 1e-5 tolerance', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const disc = buildCylinder(occ, table, {
        center: [0, 0, 0], axis: [0, 0, 1], radius: 4, height: 5,
      })
      const discMesh = solidToMesh(occ, table, disc)
      const discRows = renderFaceRows(occ, scope, table.get(disc))
      const discExpected = Math.PI * 16
      let worst = 0
      let flatSeen = 0
      discRows.forEach((row, i) => {
        if (discMesh.face_data[i].surface_type !== 'flatface') return
        flatSeen += 1
        const direct = faceArea(occ, scope, row.shape as OccShape)
        const error = Math.abs(direct - discExpected) / discExpected
        if (error > worst) worst = error
      })
      expect(flatSeen).toBe(2)
      table.release(disc)

      const outer = scope.track(makeCylinder(occ, scope, [0, 0, 0], [0, 0, 1], 6, 5))
      const inner = scope.track(makeCylinder(occ, scope, [0, 0, -1], [0, 0, 1], 2, 7))
      const ringShape = booleanWithDiff(occ, scope, outer, inner, 'cut').shape
      const ringHandle = table.register(ringShape)
      try {
        const ringMesh = solidToMesh(occ, table, ringHandle)
        const ringRows = renderFaceRows(occ, scope, table.get(ringHandle))
        const ringExpected = Math.PI * (36 - 4)
        let ringFlatSeen = 0
        ringRows.forEach((row, i) => {
          if (ringMesh.face_data[i].surface_type !== 'flatface') return
          ringFlatSeen += 1
          const direct = faceArea(occ, scope, row.shape as OccShape)
          const error = Math.abs(direct - ringExpected) / ringExpected
          if (error > worst) worst = error
        })
        expect(ringFlatSeen).toBe(2)
      } finally {
        table.release(ringHandle)
      }
      // Empirical pin: the worst measured relative error on this OCC build is
      // 4.3e-16 (disc 4.2e-16, ring 2.8e-16).
      expect(worst).toBeLessThan(1e-9)
      table.assertNoLeaks()
    } finally {
      scope.dispose()
    }
  })

  it('matches a direct faceArea read on every face of box, cylinder and extruded square', () => {
    const table = new HandleTable()
    const cases = (): Array<[string, OccHandle]> => [
      ['box', buildBox(occ, table, { dx: 10, dy: 10, dz: 5 })],
      ['cylinder', buildCylinder(occ, table, {
        center: [0, 0, 0], axis: [0, 0, 1], radius: 3, height: 10,
      })],
      ['extruded square', buildExtrudedProfile(occ, table, {
        loop: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]] as Vec3[],
        direction: [0, 0, 1],
        distance: 5,
      })],
    ]
    try {
      for (const [name, handle] of cases()) {
        const mesh = solidToMesh(occ, table, handle)
        const scope = new DisposeScope()
        try {
          const rows = renderFaceRows(occ, scope, table.get(handle))
          expect(rows, name).toHaveLength(mesh.face_data.length)
          rows.forEach((row, i) => {
            const area = mesh.face_data[i].area
            expect(area, `${name} face ${i} area presence`).toBeTypeOf('number')
            const direct = faceArea(occ, scope, row.shape as OccShape)
            expect(
              Math.abs(area! - direct),
              `${name} face ${i} relative error`,
            ).toBeLessThanOrEqual(1e-9 * direct)
          })
        } finally {
          scope.dispose()
        }
        table.release(handle)
      }
      table.assertNoLeaks()
    } finally {
      table.disposeAll()
    }
  })

  it('reads a slanted-cut cylinder above its own triangle sum by the chord error', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const shape = obliqueCylinder(occ, scope)
      const handle = table.register(shape)
      try {
        const mesh = solidToMesh(occ, table, handle)
        let triangleSum = 0
        for (const [a, b, c] of mesh.faces) {
          triangleSum += triangleArea(mesh.vertices[a], mesh.vertices[b], mesh.vertices[c])
        }
        let exact = 0
        for (const fd of mesh.face_data) {
          expect(fd.area).toBeTypeOf('number')
          exact += fd.area!
        }
        // The mesh triangles chord the elliptical cut and the cylindrical wall,
        // so the independent triangle sum sits 2.2e-4 relative below exact,
        // outside the exact-area contract and the 1e-5 disc tolerance.
        expect(exact).toBeGreaterThan(triangleSum)
        const relative = (exact - triangleSum) / exact
        expect(relative).toBeGreaterThan(1e-4)
        expect(relative).toBeLessThan(0.01)
      } finally {
        table.release(handle)
      }
      table.assertNoLeaks()
    } finally {
      scope.dispose()
    }
  })

  it('keeps a real zero-triangle sliver face slot with its exact area', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const box = scope.track(makeBox(occ, scope, 10, 10, 10))
      // A thin slab 1e-6 wide on one axis: its thin side faces are below the
      // mesher's triangulation and come out with zero triangles.
      const tool = scope.track(makeBoxAt(occ, scope, [1e-6, -1, -1], 20, 12, 12))
      const slab = booleanWithDiff(occ, scope, box, tool, 'cut').shape
      const handle = table.register(slab)
      try {
        const mesh = solidToMesh(occ, table, handle)
        const owning = new Set(mesh.triangle_to_face)
        const emptySlots = mesh.face_data.flatMap((_fd, i) => (owning.has(i) ? [] : [i]))
        expect(emptySlots.length, 'the slab has a face below the mesher').toBeGreaterThan(0)
        const rowsScope = new DisposeScope()
        try {
          const rows = renderFaceRows(occ, rowsScope, table.get(handle))
          for (const slot of emptySlots) {
            const area = mesh.face_data[slot].area
            expect(area, `sliver face ${slot} exact area`).toBeTypeOf('number')
            expect(area!).toBeGreaterThan(0)
            const direct = faceArea(occ, rowsScope, rows[slot].shape as OccShape)
            expect(Math.abs(area! - direct) / direct).toBeLessThanOrEqual(1e-9)
            expect(area!).toBeCloseTo(1e-5, 9)
          }
        } finally {
          rowsScope.dispose()
        }
      } finally {
        table.release(handle)
      }
      table.assertNoLeaks()
    } finally {
      scope.dispose()
    }
  })

  it('computeArea false leaves area absent and shapeToStlBytes unchanged without a GProp pass', () => {
    const scope = new DisposeScope()
    try {
      const box = scope.track(makeBox(occ, scope, 10, 10, 10))
      const raw = readShapeFaces(occ, scope, box, 0.1, 0.1, undefined, { computeArea: false })
      expect(raw.length).toBeGreaterThan(0)
      expect(raw.every((r) => r.area === undefined)).toBe(true)
      const mesh = assembleMesh(raw)
      expect(mesh.face_data.every((fd) => fd.area === undefined)).toBe(true)

      const spy = vi.spyOn(occ.BRepGProp, 'SurfaceProperties_1')
      let bytes: Uint8Array
      let calls: number
      try {
        bytes = shapeToStlBytes(occ, scope, box)
        calls = spy.mock.calls.length
      } finally {
        spy.mockRestore()
      }
      expect(calls).toBe(0)
      // Unchanged binary STL pin for a default-tessellation 10x10x10 box.
      expect(bytes!.length).toBe(684)
      expect(sha256HexBytes(bytes!)).toBe(
        '1bc1a15db19a1c1517248d0b103a0bb2bd813364b3ff7852de3c7893f1f2183e',
      )
    } finally {
      scope.dispose()
    }
  })
})
