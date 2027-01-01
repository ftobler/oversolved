// @vitest-environment node
//
// Real OCC + real mate solver: cylinder faces derive their anchor point from
// the B-rep axial range, so a coaxial fixed mate lands the parts on the exact
// face midpoints, including a slanted-cut cylinder whose axial extreme is an
// interior point of the ellipse rim. The same anchor point is also independent
// of tessellation deflection, pinned by remeshing directly through solidToMesh.

import { describe, it, expect } from 'vitest'
import 'fake-indexeddb/auto'
import { loadOcc } from '../occ/loadOcc'
import { DisposeScope } from '../occ/disposeScope'
import { HandleTable } from '../occ/handleTable'
import { canonicalFaces } from '../occ/partNames'
import { makeCylinder } from '../occ/primitives'
import { solidToMesh } from '../occ/tessellation'
import { toPartBundle, type Anchor, type PartBundle } from '../partBundle'
import { solveAssembly, type AssemblyBuildResponse } from '../solveAssembly'
import { freshDb, identityTransform, makeRelay, translationTransform } from '../solveAssemblyTestUtils'
import { loadPkgNodeExport, PKG_MATE } from '@/wasm-kernel/loadPkgNode'
import { slantedCutCylinder, SLANT_MAX_Z } from '../occ/__tests__/axialFixtures'
import type { PartResult, Transform3D } from '@/types/cad'
import type { OccModule, OccShape } from '../occ/occTypes'
import type { OccHandle } from '../occ/handleTable'

const oc = await loadOcc()
const solveMate = loadPkgNodeExport<(input: Uint8Array) => Uint8Array>('solve_mate_bytes', PKG_MATE)

function bundleOf(
  occ: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  handle: OccHandle,
  shape: OccShape,
  docId: string,
  deflection?: number,
): { bundle: PartBundle; triangleCount: number } {
  const faceCount = canonicalFaces(occ, scope, shape).length
  const faceUuids = Array.from({ length: faceCount }, (_, i) => `${docId}_f${i}`)
  const mesh = solidToMesh(occ, table, handle, {
    createdBy: 'fixture',
    partId: 'body_fixture',
    faceUuids,
    ...(deflection !== undefined && { deflection }),
  })
  const part: PartResult = {
    id: 'body_fixture', created_by: 'fixture', modified_by: [], mesh,
  }
  return {
    bundle: toPartBundle(docId, '1', { body_fixture: part }),
    triangleCount: mesh.faces.length,
  }
}

function plainCylinderBundle(occ: OccModule, docId: string, height: number): PartBundle {
  const scope = new DisposeScope()
  const table = new HandleTable()
  try {
    const shape = scope.track(makeCylinder(occ, scope, [0, 0, 0], [0, 0, 1], 4, height))
    scope.detach(shape)
    const handle = table.register(shape)
    return bundleOf(occ, scope, table, handle, shape, docId).bundle
  } finally {
    table.disposeAll()
    scope.dispose()
  }
}

function slantedCylinderBundle(occ: OccModule, docId: string): PartBundle {
  const scope = new DisposeScope()
  const table = new HandleTable()
  try {
    const shape = slantedCutCylinder(occ, scope)
    scope.detach(shape)
    const handle = table.register(shape)
    return bundleOf(occ, scope, table, handle, shape, docId).bundle
  } finally {
    table.disposeAll()
    scope.dispose()
  }
}

function cylinderAnchor(bundle: PartBundle): [string, Anchor] {
  const hits = Object.entries(bundle.anchors)
    .filter(([, a]) => a.kind === 'cylinder' && a.geom_hash.startsWith('@u|'))
  expect(hits).toHaveLength(1)
  return hits[0]
}

function quatRotate(q: Transform3D, p: [number, number, number]): [number, number, number] {
  const [x, y, z] = p
  const { qx, qy, qz, qw } = q
  const ix = qw * x + qy * z - qz * y
  const iy = qw * y + qz * x - qx * z
  const iz = qw * z + qx * y - qy * x
  const iw = -qx * x - qy * y - qz * z
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ]
}

describe.skipIf(!oc || !solveMate)('cylinder midpoint anchors through a real mate', () => {
  const occ = oc!

  async function solveMateBetween(
    bundleA: PartBundle,
    anchorA: string,
    bundleB: PartBundle,
    anchorB: string,
  ): Promise<AssemblyBuildResponse> {
    freshDb()
    return solveAssembly(
      [
        { handle: 'p1', doc_id: 'doc-a', transform: identityTransform(), fixed: true, bundle: bundleA },
        { handle: 'p2', doc_id: 'doc-b', transform: translationTransform(30, 0, 0), bundle: bundleB },
      ],
      { 'doc-a': '1', 'doc-b': '1' },
      [{
        id: 'm1', kind: 'fixed' as const,
        ref_a: { part: 'p1', anchor: anchorA },
        ref_b: { part: 'p2', anchor: anchorB },
      }],
      makeRelay().relay,
      solveMate!,
    )
  }

  function expectSolvedAt(
    result: AssemblyBuildResponse,
    bundleA: PartBundle, anchorA: string,
    bundleB: PartBundle, anchorB: string,
  ): void {
    const status = result.status.mates['m1']
    expect(status.error).toBeUndefined()
    expect(status.stale).toBe(false)
    expect(status.residual).toBeLessThan(1e-4)
    const p1 = result.transforms['p1']
    const p2 = result.transforms['p2']
    expect(p1).toEqual(identityTransform())
    const a = bundleA.anchors[anchorA].point
    const b = bundleB.anchors[anchorB].point
    const rb = quatRotate(p2, b)
    expect(p2.tx + rb[0]).toBeCloseTo(a[0], 4)
    expect(p2.ty + rb[1]).toBeCloseTo(a[1], 4)
    expect(p2.tz + rb[2]).toBeCloseTo(a[2], 4)
  }

  it('places two plain cylinder faces at their analytic face midpoints', async () => {
    const bundleA = plainCylinderBundle(occ, 'doc-a', 10)
    const bundleB = plainCylinderBundle(occ, 'doc-b', 20)
    const [anchorA, a] = cylinderAnchor(bundleA)
    const [anchorB, b] = cylinderAnchor(bundleB)
    for (let k = 0; k < 2; k++) {
      expect(a.point[k]).toBeCloseTo(0, 9)
      expect(b.point[k]).toBeCloseTo(0, 9)
    }
    expect(a.point[2]).toBeCloseTo(5, 9)
    expect(b.point[2]).toBeCloseTo(10, 9)

    const result = await solveMateBetween(bundleA, anchorA, bundleB, anchorB)
    expectSolvedAt(result, bundleA, anchorA, bundleB, anchorB)
    // p2's local midpoint 10 lands on p1's midpoint 5: translation -5, not 0
    // (both surface frame origins sit at z = 0).
    expect(result.transforms['p2'].tx).toBeCloseTo(0, 4)
    expect(result.transforms['p2'].ty).toBeCloseTo(0, 4)
    expect(result.transforms['p2'].tz).toBeCloseTo(-5, 4)
  })

  it('places a slanted-cut cylinder face midpoint on a plain cylinder face midpoint', async () => {
    const bundleA = plainCylinderBundle(occ, 'doc-a', 10)
    const bundleB = slantedCylinderBundle(occ, 'doc-b')
    const [anchorA, a] = cylinderAnchor(bundleA)
    const [anchorB, b] = cylinderAnchor(bundleB)
    expect(a.point[2]).toBeCloseTo(5, 9)
    expect(b.point[2]).toBeCloseTo(SLANT_MAX_Z / 2, 9)

    const result = await solveMateBetween(bundleA, anchorA, bundleB, anchorB)
    expectSolvedAt(result, bundleA, anchorA, bundleB, anchorB)
    expect(result.transforms['p2'].tx).toBeCloseTo(0, 4)
    expect(result.transforms['p2'].ty).toBeCloseTo(0, 4)
    expect(result.transforms['p2'].tz).toBeCloseTo(5 - SLANT_MAX_Z / 2, 4)
  })

  it('reads the same anchor point at deflection 0.1 and 1.0 after remeshing', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const shape = slantedCutCylinder(occ, scope)
      scope.detach(shape)
      const handle = table.register(shape)

      const coarse = bundleOf(occ, scope, table, handle, shape, 'doc-a', 1.0)
      const fine = bundleOf(occ, scope, table, handle, shape, 'doc-a', 0.1)
      // The mesher actually re-triangulated between the passes (coarse to fine).
      expect(coarse.triangleCount).not.toBe(fine.triangleCount)

      const a = cylinderAnchor(coarse.bundle)[1]
      const b = cylinderAnchor(fine.bundle)[1]
      expect(a.point[0]).toBeCloseTo(0, 9)
      expect(a.point[1]).toBeCloseTo(0, 9)
      expect(a.point[2]).toBeCloseTo(SLANT_MAX_Z / 2, 9)
      for (let k = 0; k < 3; k++) {
        expect(Math.abs(a.point[k] - b.point[k])).toBeLessThan(1e-9)
      }
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  })
})
