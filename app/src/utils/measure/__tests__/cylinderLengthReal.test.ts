// @vitest-environment node
//
// Real-OCC pin for cylinder length measurement: the reported axial length is
// the B-rep face range (`axial_hi - axial_lo`), never a projection of mesh
// vertices. It is exact on a slanted cut and identical across remeshing
// deflections, for both the part and assembly adapters.

import { describe, it, expect } from 'vitest'
import { loadOcc } from '@/kernel/occ/loadOcc'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { HandleTable, type OccHandle } from '@/kernel/occ/handleTable'
import { makeCylinder } from '@/kernel/occ/primitives'
import { solidToMesh } from '@/kernel/occ/tessellation'
import { toPartMesh } from '@/kernel/partBundle'
import { partPrimitive } from '@/utils/measure/adapters/part'
import { bundleEntityPrimitive } from '@/utils/measure/adapters/bundle'
import { isKernelAsk, measureOne } from '@/utils/measure/rules'
import { formatReadouts } from '@/utils/measure/format'
import { slantedCutCylinder, SLANT_HEIGHT, SLANT_MAX_Z } from '@/kernel/occ/__tests__/axialFixtures'
import type { PartResult } from '@/types/cad'
import type { OccShape } from '@/kernel/occ/occTypes'
import type { TessMesh } from '@/kernel/occ/tessellation'

const oc = await loadOcc()

function partOfMesh(mesh: TessMesh): PartResult {
  return { id: 'body_1', created_by: 'fixture', modified_by: [], mesh }
}

function cylinderIndex(part: PartResult): number {
  const index = (part.mesh?.face_data ?? []).findIndex((face) => face.surface_type === 'cylinderface')
  if (index < 0) throw new Error('no cylinder face in mesh')
  return index
}

function cylinderQuery(part: PartResult, index: number): string {
  const query = part.mesh?.face_queries?.[index]
  if (!query) throw new Error(`no query for cylinder face ${index}`)
  return query
}

function primitiveLength(primitive: unknown): number | undefined {
  return (primitive as { length?: number } | null)?.length
}

function readout(result: ReturnType<typeof measureOne>): string[] {
  if (result === null || isKernelAsk(result)) throw new Error('expected a readout')
  return formatReadouts(result)
}

function registerCylinder(scope: DisposeScope, shape: OccShape): { table: HandleTable; handle: OccHandle } {
  scope.detach(shape)
  const table = new HandleTable()
  return { table, handle: table.register(shape) }
}

describe.skipIf(!oc)('cylinder length measurement (real OCC)', () => {
  const occ = oc!

  it('reports a full cylinder face height from the B-rep range in both adapters', () => {
    const scope = new DisposeScope()
    const shape = scope.track(makeCylinder(occ, scope, [0, 0, 0], [0, 0, 1], 4, 10))
    const { table, handle } = registerCylinder(scope, shape)
    try {
      const mesh = solidToMesh(occ, table, handle, { createdBy: 'fixture', partId: 'body_1' })
      const part = partOfMesh(mesh)
      const index = cylinderIndex(part)
      const query = cylinderQuery(part, index)
      const partResult = measureOne(partPrimitive(query, { body_1: part })!)
      expect(readout(partResult)).toEqual(['diameter 8.000 mm', 'length 10.000 mm'])

      const partMesh = toPartMesh(part)
      const bundlePrimitive = bundleEntityPrimitive(
        { edges: partMesh.edges, faces: partMesh.faces }, 'face', index, query,
      )
      expect(readout(measureOne(bundlePrimitive!))).toEqual(readout(partResult))
      expect(primitiveLength(bundlePrimitive)).toBeCloseTo(10, 9)
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  })

  it('reports a slanted-cut cylinder by its B-rep axial extent, below the full height', () => {
    const scope = new DisposeScope()
    const shape = slantedCutCylinder(occ, scope)
    const { table, handle } = registerCylinder(scope, shape)
    try {
      const mesh = solidToMesh(occ, table, handle, { createdBy: 'fixture', partId: 'body_1' })
      const part = partOfMesh(mesh)
      const index = cylinderIndex(part)
      const query = cylinderQuery(part, index)
      const partResult = partPrimitive(query, { body_1: part })
      expect(primitiveLength(partResult)).toBeCloseTo(SLANT_MAX_Z, 9)
      expect(primitiveLength(partResult)!).toBeLessThan(SLANT_HEIGHT)

      const partMesh = toPartMesh(part)
      const bundlePrimitive = bundleEntityPrimitive(
        { edges: partMesh.edges, faces: partMesh.faces }, 'face', index, query,
      )
      expect(primitiveLength(bundlePrimitive)).toBeCloseTo(SLANT_MAX_Z, 9)
      expect(primitiveLength(bundlePrimitive)!).toBeLessThan(SLANT_HEIGHT)

      const partReadout = measureOne(partResult!)
      if (partReadout === null || isKernelAsk(partReadout)) throw new Error('expected a readout')
      expect(readout(measureOne(bundlePrimitive!))).toEqual(readout(partReadout))
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  })

  it('reports the same cylinder length at deflection 0.1 and 1.0 after remeshing', () => {
    const scope = new DisposeScope()
    const shape = slantedCutCylinder(occ, scope)
    const { table, handle } = registerCylinder(scope, shape)
    try {
      const coarse = solidToMesh(occ, table, handle, {
        createdBy: 'fixture', partId: 'body_1', deflection: 1.0,
      })
      const fine = solidToMesh(occ, table, handle, {
        createdBy: 'fixture', partId: 'body_1', deflection: 0.1,
      })
      // The pin is vacuous unless the two passes actually re-triangulated.
      expect(coarse.faces.length).not.toBe(fine.faces.length)

      const coarsePart = partOfMesh(coarse)
      const finePart = partOfMesh(fine)
      const coarseIndex = cylinderIndex(coarsePart)
      const fineIndex = cylinderIndex(finePart)
      const coarsePrimitive = partPrimitive(cylinderQuery(coarsePart, coarseIndex), { body_1: coarsePart })
      const finePrimitive = partPrimitive(cylinderQuery(finePart, fineIndex), { body_1: finePart })
      const coarseLength = primitiveLength(coarsePrimitive)!
      const fineLength = primitiveLength(finePrimitive)!
      expect(coarseLength).toBeCloseTo(SLANT_MAX_Z, 9)
      expect(Math.abs(coarseLength - fineLength)).toBeLessThan(1e-9)

      const coarsePartMesh = toPartMesh(coarsePart)
      const finePartMesh = toPartMesh(finePart)
      const coarseFact = coarsePartMesh.faces![coarseIndex]
      const fineFact = finePartMesh.faces![fineIndex]
      expect(Math.abs((coarseFact.axial_length ?? NaN) - (fineFact.axial_length ?? NaN)))
        .toBeLessThan(1e-9)
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  })
})
