// @vitest-environment node
//
// A chamfer distance that cannot fit into its wall. `BRepFilletAPI_MakeChamfer`
// reports only `build_failed` (the practice repro: 0.25 on a 0.2 shell rim).
// The refusal says that it could not be built and names the authored values,
// never a measured width or a smaller value (user decision, 2026-12-13).
//
// Skips when the OCC build is absent.

import { describe, it, expect } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { DisposeScope } from '../../occ/disposeScope'
import { HandleTable } from '../../occ/handleTable'
import { booleanWithDiff } from '../../occ/booleans'
import { makeBoxAt, edgeToGeom } from '../../occ/primitives'
import { canonicalEdges } from '../../occ/partNames'
import { partFrame, compareEdgeSortKeys } from '../../occ/tessellation'
import { Repository } from '../../query'
import { barePart } from '../shared/partResolution'
import { solveChamfer } from '../filletChamfer'
import type { PartSolid } from '../../types3d'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { EdgeData } from '@/types/cad'

const loadedOcc = await loadOcc()
const hasOcc = loadedOcc !== null
const oc = loadedOcc!

/** An L bracket with a 0.2 mm wall: a base plate plus a thin upright. */
function bracket(ocm: OccModule, scope: DisposeScope): OccShape {
  const base = makeBoxAt(ocm, scope, [0, 0, 0], 10, 10, 2)
  const wall = makeBoxAt(ocm, scope, [0, 0, 2], 10, 0.2, 10)
  return scope.track(booleanWithDiff(ocm, scope, base, wall, 'fuse').shape)
}

/** The alias index of the upright's 10 mm top edge (z = 12), in display order. */
function topEdgeIndex(ocm: OccModule, scope: DisposeScope, shape: OccShape): number {
  const withGeom: { ed: EdgeData; sortKey: ReturnType<typeof edgeToGeom>['sortKey'] }[] = []
  for (const te of canonicalEdges(ocm, scope, shape)) {
    if (ocm.BRep_Tool.Degenerated?.(te)) continue
    try {
      const geom = edgeToGeom(ocm, scope, te)
      withGeom.push({ ed: geom.ed, sortKey: geom.sortKey })
    } catch {
      // A geometry read that fails has no display sort key, so its alias lands
      // after the sorted edges; it cannot be the target this test asks for.
    }
  }
  withGeom.sort((a, b) => compareEdgeSortKeys(a.sortKey, b.sortKey))
  return withGeom.findIndex(({ ed }) => {
    if (ed.kind !== 'line') return false
    const top = Math.abs(ed.start[2] - 12) < 1e-6 && Math.abs(ed.end[2] - 12) < 1e-6
    const length = Math.hypot(ed.end[0] - ed.start[0], ed.end[1] - ed.start[1], ed.end[2] - ed.start[2])
    return top && Math.abs(length - 10) < 1e-6
  })
}

describe.skipIf(!hasOcc)('chamfer refusal text (real OCC)', () => {
  function rig(): { scope: DisposeScope; table: HandleTable; store: Record<string, PartSolid>; index: number } {
    const scope = new DisposeScope()
    const table = new HandleTable()
    const store: Record<string, PartSolid> = {}
    const part = barePart('body_b', 'b')
    part.shape = table.register(bracket(oc, scope), part.created_by)
    store.body_b = part
    const shape = table.get<OccShape>(part.shape!)
    // The alias numbering uses this frame; computing it here keeps the helper
    // and the leaf on the same normalisation.
    partFrame(oc, scope, shape)
    return { scope, table, store, index: topEdgeIndex(oc, scope, shape) }
  }

  function refused(index: number, chamfer: Record<string, unknown>): string {
    const r = rig()
    let message = ''
    try {
      solveChamfer(oc, r.scope, r.table, {
        id: 'ch1',
        chamfer: { edges: [`?body_b:edge:${index}`], ...chamfer },
      }, new Repository(), r.store)
    } catch (e) {
      message = (e as Error).message
    }
    r.scope.dispose()
    expect(message).toContain('chamfer: body_b: could not be built with')
    expect(message).not.toMatch(/use <|consumes|try a smaller|tangent|end face|width/)
    return message
  }

  it('refuses 0.25 on a 0.2 wall with the plain text', () => {
    const r = rig()
    expect(r.index).toBeGreaterThanOrEqual(0)
    expect(refused(r.index, { distance: 0.25, kind: 'distance', angle: 45 }))
      .toBe('chamfer: body_b: could not be built with distance 0.25 on the picked edge(s)')
  })

  it('a distance that fits still builds and is not refused', () => {
    const r = rig()
    const res = solveChamfer(oc, r.scope, r.table, {
      id: 'ch1',
      chamfer: { edges: [`?body_b:edge:${r.index}`], distance: 0.1, kind: 'distance', angle: 45 },
    }, new Repository(), r.store)
    expect(res.status).toBe('ok')
    r.scope.dispose()
  })

  it('names both authored distances of a two-distance chamfer', () => {
    const r = rig()
    const message = refused(r.index, { distance: 0.25, distance2: 0.3, kind: 'two_distance', angle: 45 })
    expect(message).toContain('distance 0.25 and distance2 0.3')
  })

  it('names the distance and the angle of an angle-distance chamfer', () => {
    const r = rig()
    const message = refused(r.index, { distance: 0.25, kind: 'angle_distance', angle: 45 })
    expect(message).toContain('distance 0.25 at 45 deg')
  })
})
