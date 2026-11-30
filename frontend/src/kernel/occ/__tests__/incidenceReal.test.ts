// @vitest-environment node
//
// `buildIncidence` moved out of `moveFaceTweak.ts` unchanged. The move-face
// suite is the guard; this test pins the extraction itself: canonical counts on
// a box and a holed plate, the two-way maps, and the wire's canonical
// `edgeFaceIndices` pairs.

import { describe, expect, it } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { buildIncidence, edgeFaceIndices } from '@/kernel/occ/incidence'
import { canonicalEdges, canonicalFaces, canonicalVertices } from '@/kernel/occ/partNames'
import type { OccSubShape } from '@/kernel/occ/occTypes'
import { makeBoxAt } from '@/kernel/occ/primitives'
import { cut, bore } from '@/kernel/sheet/__fixtures__/profiles'

const oc = occInstalled() ? await loadOcc() : null

describe.skipIf(!oc)('canonical incidence', () => {
  it('a box has 6 faces, 12 edges and 8 vertices and every edge names one or two faces', () => {
    const scope = new DisposeScope()
    try {
      const box = makeBoxAt(oc!, scope, [0, 0, 0], 10, 20, 5)
      const inc = buildIncidence(oc!, scope, box)
      expect(inc.faces).toHaveLength(6)
      expect(inc.edges).toHaveLength(12)
      expect(inc.vertices).toHaveLength(8)
      expect(canonicalFaces(oc!, scope, box)).toHaveLength(6)
      expect(canonicalEdges(oc!, scope, box)).toHaveLength(12)
      expect(canonicalVertices(oc!, scope, box)).toHaveLength(8)
      const pairs = edgeFaceIndices(inc, inc.faces as OccSubShape[], inc.edges as OccSubShape[])
      expect(pairs).toHaveLength(12)
      for (const pair of pairs) {
        expect(pair[0]).toBeGreaterThanOrEqual(0)
        if (pair[1] !== undefined) expect(pair[1]).toBeGreaterThanOrEqual(0)
      }
      for (const face of inc.faces) {
        expect((inc.edgesOfFace.get(face as OccSubShape) ?? []).length).toBeGreaterThanOrEqual(3)
      }
    } finally {
      scope.dispose()
    }
  }, 120_000)

  it('a holed plate adds a hole loop and its wall to the incidence', () => {
    const scope = new DisposeScope()
    try {
      const plate = makeBoxAt(oc!, scope, [0, 0, 0], 40, 40, 2)
      const drilled = cut(oc!, scope, plate, [bore(oc!, scope, [20, 20, -5], [0, 0, 1], 4, 20)])
      const inc = buildIncidence(oc!, scope, drilled)
      // 6 box faces + the bore wall.
      expect(inc.faces).toHaveLength(7)
      // 12 box edges + the hole rims (the cut may also add a seam or a split).
      expect(inc.edges.length).toBeGreaterThanOrEqual(14)
      const pairs = edgeFaceIndices(inc, inc.faces as OccSubShape[], inc.edges as OccSubShape[])
      const holeWalls = pairs.filter((p) => p[1] !== undefined).length
      expect(holeWalls).toBe(14)
    } finally {
      scope.dispose()
    }
  }, 120_000)
})
