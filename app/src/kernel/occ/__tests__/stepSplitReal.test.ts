// @vitest-environment node
//
// Gated real-OCC test for the B2 import's kernel half: one STEP file in, one
// STEP file per solid out. The fixture is built in this test (two disjoint
// boxes compounded and written), so the expected volumes and boxes are exact.
//
// Skips when the OCC build is absent. Install:
//   cd app && npm run occ:install

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../loadOcc'
import { DisposeScope } from '../disposeScope'
import type { OccModule, OccShape } from '../occTypes'
import { makeBoxAt } from '../primitives'
import { stepBytesToShape, stepBytesToShapeWithIdentity, stepShapeToBytes } from '../stepIo'
import { shapeBbox } from '../faceBounds'
import { volumeOf } from '../booleans'
import { splitSolids } from '../../features/partSplit'
import { importedSolidOrder } from '../importOrder'
import { splitStepSolids } from '../stepSplit'
import { TOL_VOLUME_SUM } from '../../solverConstants'
import { HandleTable } from '../handleTable'
import { Repository } from '../../query'
import { solveImportStep } from '../../features/importStep'
import type { PartSolid } from '../../types3d'

const oc = await loadOcc()

// Two boxes far enough apart that no tolerance can read them as touching.
const BOX = 10
const OFFSET = 40

function compound(occ: OccModule, scope: DisposeScope, shapes: OccShape[]): OccShape {
  const builder = scope.track(new occ.BRep_Builder())
  const out = scope.track(new occ.TopoDS_Compound())
  builder.MakeCompound(out)
  for (const shape of shapes) builder.Add(out, shape)
  return out
}

// A face on its own: the shape a surfaces-only file carries, with no solid for
// the split to find.
function loneFace(occ: OccModule, scope: DisposeScope): OccShape {
  const box = scope.track(makeBoxAt(occ, scope, [0, 0, 0], BOX, BOX, BOX))
  const exp = scope.track(new occ.TopExp_Explorer_2(box, occ.TopAbs_ShapeEnum.TopAbs_FACE, occ.TopAbs_ShapeEnum.TopAbs_SHAPE))
  return scope.track(occ.TopoDS.Face_1(exp.Current()))
}

// A long anchor bar plus two tiny disjoint solids whose normalized centroid
// separation is below SPLIT_EPS: the old geometric split refuses this shape as
// a near-tie, while the STEP identity order has no trouble. The right solid is
// added before the left one so entity-id order is the reverse of centroid order.
function nearTieStepBytes(occ: OccModule): Uint8Array {
  const scope = new DisposeScope()
  try {
    const anchor = makeBoxAt(occ, scope, [0, 0, 0], 1000, 10, 10)
    const left = makeBoxAt(occ, scope, [500, 20, 0], 0.2, 0.2, 0.2)
    const right = makeBoxAt(occ, scope, [500.5, 20, 0], 0.2, 0.2, 0.2)
    return stepShapeToBytes(occ, scope, compound(occ, scope, [anchor, right, left]))
  } finally {
    scope.dispose()
  }
}

/** Two solids with the same STEP face signature and the same placement. */
function duplicateStepBytes(occ: OccModule): Uint8Array {
  const scope = new DisposeScope()
  try {
    const box = makeBoxAt(occ, scope, [0, 0, 0], BOX, BOX, BOX)
    return stepShapeToBytes(occ, scope, compound(occ, scope, [box, box]))
  } finally {
    scope.dispose()
  }
}

describe.skipIf(!oc)('splitStepSolids (real OCC)', () => {
  let occ: OccModule
  beforeAll(() => {
    if (!oc) throw new Error('unreachable: skipIf guards this')
    occ = oc
  })

  it('writes one STEP file per solid, keeping each volume and world box', () => {
    const scope = new DisposeScope()
    try {
      const first = scope.track(makeBoxAt(occ, scope, [0, 0, 0], BOX, BOX, BOX))
      const second = scope.track(makeBoxAt(occ, scope, [OFFSET, 0, 0], BOX, BOX, BOX))
      const bytes = stepShapeToBytes(occ, scope, compound(occ, scope, [first, second]))

      const split = splitStepSolids(occ, scope, bytes)
      expect(split.solids).toHaveLength(2)
      expect(split.leftovers).toBe(0)

      const readBack = split.solids.map((solid) => {
        const read = scope.track(stepBytesToShape(occ, scope, solid.bytes))
        expect(splitSolids(occ, scope, read)).toHaveLength(1)
        return read
      })
      const sourceRead = stepBytesToShapeWithIdentity(occ, scope, bytes)
      const sourceShape = scope.track(sourceRead.shape)
      const sourceSolids = importedSolidOrder(occ, scope, sourceShape, sourceRead.faceStepIds)
      readBack.forEach((shape, index) => {
        const volume = Math.abs(volumeOf(occ, scope, shape))
        expect(Math.abs(volume - BOX ** 3)).toBeLessThanOrEqual(TOL_VOLUME_SUM * BOX ** 3)
        expect(Math.abs(split.solids[index].volume - BOX ** 3)).toBeLessThanOrEqual(TOL_VOLUME_SUM * BOX ** 3)
        // World placement survives: the split file is not recentred.
        const box = shapeBbox(occ, scope, shape)
        const source = shapeBbox(occ, scope, sourceSolids[index])
        box.forEach((value, i) => expect(value).toBeCloseTo(source[i], 9))
      })
    } finally {
      scope.dispose()
    }
  })

  it('writes the near-tie solids in the same STEP identity order as the part import', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const bytes = nearTieStepBytes(occ)
      const split = splitStepSolids(occ, scope, bytes)
      const partStore: Record<string, PartSolid> = {}
      const result = solveImportStep(
        occ, scope, table,
        { id: 'impTie', file_id: 'impTie' },
        new Repository(), partStore, new Map([['impTie', bytes]]),
      )
      expect(split.solids).toHaveLength(3)
      expect(result.body_ids).toHaveLength(3)
      const parts = result.body_ids.map((id) => table.get<OccShape>(partStore[id].shape!))
      parts.forEach((part, index) => {
        expect(split.solids[index].volume).toBeCloseTo(Math.abs(volumeOf(occ, scope, part)), 6)
        const splitShape = scope.track(stepBytesToShape(occ, scope, split.solids[index].bytes))
        const splitBox = shapeBbox(occ, scope, splitShape)
        const partBox = shapeBbox(occ, scope, part)
        splitBox.forEach((value, at) => expect(value).toBeCloseTo(partBox[at], 6))
      })
      // The two thin solids weigh the same; their box positions are what pin
      // that B2 and B1 agree on the identity order between them.
      expect(split.solids[1].volume).toBeCloseTo(split.solids[2].volume, 9)
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  })

  it('refuses two solids with the same STEP face signature and exact placement', () => {
    const scope = new DisposeScope()
    try {
      expect(() => splitStepSolids(occ, scope, duplicateStepBytes(occ)))
        .toThrow(/same STEP face identity and placement transform/)
    } finally {
      scope.dispose()
    }
  })

  it('reports zero solids and the leftover faces of a surfaces-only file', () => {
    const scope = new DisposeScope()
    try {
      const bytes = stepShapeToBytes(occ, scope, loneFace(occ, scope))

      const split = splitStepSolids(occ, scope, bytes)

      expect(split.solids).toEqual([])
      expect(split.leftovers).toBeGreaterThan(0)
    } finally {
      scope.dispose()
    }
  })

  it('keeps a single solid whole', () => {
    const scope = new DisposeScope()
    try {
      const box = scope.track(makeBoxAt(occ, scope, [3, 4, 5], BOX, BOX, BOX))
      const bytes = stepShapeToBytes(occ, scope, box)

      const split = splitStepSolids(occ, scope, bytes)

      expect(split.solids).toHaveLength(1)
      expect(split.leftovers).toBe(0)
      const read = scope.track(stepBytesToShape(occ, scope, split.solids[0].bytes))
      const splitBox = shapeBbox(occ, scope, read)
      const sourceBox = shapeBbox(occ, scope, box)
      splitBox.forEach((value, i) => expect(value).toBeCloseTo(sourceBox[i], 9))
    } finally {
      scope.dispose()
    }
  })
})
