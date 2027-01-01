// @vitest-environment node
//
// Real-OCC geometry for the transform's translation kinds: point-to-point
// target moves and the two direction kinds, including cylinder and cone faces
// whose axial extent is read through OCC. Pure branch coverage lives in
// transformMirrorBranches.test.ts; this file measures the moved body.

import { describe, it, expect } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { DisposeScope } from '../../occ/disposeScope'
import { HandleTable } from '../../occ/handleTable'
import {
  faceSurfaceType, makeBoxAt, makeCone, makeCylinderWithFaces, shapeBndBox,
} from '../../occ/primitives'
import { sortedFacesOf } from '../../occ/faceLoops'
import { Repository } from '../../query'
import { solveTransform } from '../transformMirror'
import { resolveFeatureExpressions } from '../../solverRegistry'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { PartSolid } from '../../types3d'

const oc = await loadOcc()

type PartStore = Record<string, PartSolid>

function boxPart(
  occModule: OccModule, scope: DisposeScope, table: HandleTable,
  origin: [number, number, number], size: [number, number, number],
  id = 'body_s', createdBy = 'ex_s',
): PartSolid {
  const shape = makeBoxAt(occModule, scope, origin, size[0], size[1], size[2])
  return {
    id,
    created_by: createdBy,
    modified_by: [],
    shape: table.register(shape, createdBy),
    sketch_id: 'sk_' + id,
    brep_diff: null,
    profile_queries: [],
  }
}

function bboxOf(
  occModule: OccModule, scope: DisposeScope, table: HandleTable, part: PartSolid,
): [number, number, number, number, number, number] {
  const box = shapeBndBox(occModule, scope, table.get<OccShape>(part.shape!))
  return [...box.min, ...box.max]
}

function expectClose(actual: readonly number[], expected: readonly number[], digits = 4): void {
  for (let i = 0; i < expected.length; i++) expect(actual[i], `bbox[${i}]`).toBeCloseTo(expected[i], digits)
}

function faceIndexOfType(
  occModule: OccModule, scope: DisposeScope, shape: OccShape, type: string,
): number {
  const faces = sortedFacesOf(occModule, scope, shape)
  const index = faces.findIndex(face => faceSurfaceType(occModule, scope, face) === type)
  if (index < 0) throw new Error(`no ${type} face`)
  return index
}

describe.skipIf(!oc)('transform translation kinds (real OCC)', () => {
  it('moves by target minus reference and ignores the manual vector in target mode', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const repo = new Repository()
      repo.register('from', { type: 'vertex', origin: [1, 1, 1] })
      repo.register('to', { type: 'vertex', origin: [4, 6, 9] })
      const store: PartStore = {
        body_s: boxPart(oc!, scope, table, [0, 0, 0], [4, 4, 4]),
      }
      const result = solveTransform(oc!, scope, table, {
        id: 'tr1', kind: 'transform',
        transform: {
          bodies: ['body_s'], operation: 'new', kind: 'target',
          translation: [100, 100, 100],
          translation_from: '@from', translation_to: '@to',
        },
      }, repo, store)
      expect(result.status).toBe('ok')
      expectClose(bboxOf(oc!, scope, table, store[result.body_id as string]), [3, 5, 8, 7, 9, 12])
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  })

  it('defaults a missing target end to the origin', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const repo = new Repository()
      repo.register('to', { type: 'vertex', origin: [4, 6, 9] })
      const store: PartStore = {
        body_s: boxPart(oc!, scope, table, [0, 0, 0], [4, 4, 4]),
      }
      const result = solveTransform(oc!, scope, table, {
        id: 'tr1', kind: 'transform',
        transform: { bodies: ['body_s'], operation: 'new', kind: 'target', translation_to: '@to' },
      }, repo, store)
      expect(result.status).toBe('ok')
      expectClose(bboxOf(oc!, scope, table, store[result.body_id as string]), [4, 6, 9, 8, 10, 13])
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  })

  it('translates along a direction pick by the typed distance, with invert', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const repo = new Repository()
      repo.register('edge', { start: [0, 0, 0], end: [0, 0, 1] })
      const store: PartStore = {
        body_s: boxPart(oc!, scope, table, [0, 0, 0], [4, 4, 4]),
      }
      const result = solveTransform(oc!, scope, table, {
        id: 'tr1', kind: 'transform',
        transform: {
          bodies: ['body_s'], operation: 'new', kind: 'direction_distance',
          direction_query: '@edge', distance: 5,
        },
      }, repo, store)
      expect(result.status).toBe('ok')
      expectClose(bboxOf(oc!, scope, table, store[result.body_id as string]), [0, 0, 5, 4, 4, 9])

      const flippedStore: PartStore = {
        body_s: boxPart(oc!, scope, table, [0, 0, 0], [4, 4, 4]),
      }
      const flipped = solveTransform(oc!, scope, table, {
        id: 'tr2', kind: 'transform',
        transform: {
          bodies: ['body_s'], operation: 'new', kind: 'direction_distance',
          direction_query: '@edge', distance: 5, invert: true,
        },
      }, repo, flippedStore)
      expect(flipped.status).toBe('ok')
      expectClose(bboxOf(oc!, scope, table, flippedStore[flipped.body_id as string]), [0, 0, -5, 4, 4, -1])
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  })

  it('translates along a body straight edge and a sketch line by their own length', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const repo = new Repository()
      repo.register('edge', { start: [0, 0, 0], end: [0, 12, 0] })
      const store: PartStore = {
        body_s: boxPart(oc!, scope, table, [0, 0, 0], [4, 4, 4]),
      }
      const result = solveTransform(oc!, scope, table, {
        id: 'tr1', kind: 'transform',
        transform: {
          bodies: ['body_s'], operation: 'new', kind: 'directive_length',
          direction_query: '@edge', distance: 99,
        },
      }, repo, store)
      expect(result.status).toBe('ok')
      expectClose(bboxOf(oc!, scope, table, store[result.body_id as string]), [0, 12, 0, 4, 16, 4])

      repo.elements.set('_pt_sk', {
        origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1],
      })
      repo.register('sk/l1', { external_params: [0, 0, 8, 0], kind: 'line', sketch_id: 'sk' })
      const sketchStore: PartStore = {
        body_s: boxPart(oc!, scope, table, [0, 0, 0], [4, 4, 4]),
      }
      const sketchResult = solveTransform(oc!, scope, table, {
        id: 'tr2', kind: 'transform',
        transform: {
          bodies: ['body_s'], operation: 'new', kind: 'directive_length', direction_query: '@sk/l1',
        },
      }, repo, sketchStore)
      expect(sketchResult.status).toBe('ok')
      expectClose(bboxOf(oc!, scope, table, sketchStore[sketchResult.body_id as string]), [8, 0, 0, 12, 4, 4])
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  })

  it('resolves a transform distance expression before solving', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const repo = new Repository()
      repo.register('edge', { start: [0, 0, 0], end: [1, 0, 0] })
      const raw = {
        id: 'tr1', kind: 'transform',
        transform: {
          bodies: ['body_s'], operation: 'new', kind: 'direction_distance',
          direction_query: '@edge', distance: 'span / 2',
        },
      }
      const resolved = resolveFeatureExpressions(raw, { span: 10 })
      if ('exception' in resolved) throw new Error(resolved.exception)
      const store: PartStore = {
        body_s: boxPart(oc!, scope, table, [0, 0, 0], [4, 4, 4]),
      }
      const result = solveTransform(oc!, scope, table, resolved.feature, repo, store)
      expect(result.status, String(result.exception)).toBe('ok')
      expectClose(bboxOf(oc!, scope, table, store[result.body_id as string]), [5, 0, 0, 9, 4, 4])

      const invalid = resolveFeatureExpressions(
        { ...raw, transform: { ...raw.transform, distance: 'span +' } },
        { span: 10 },
      )
      expect(invalid).toHaveProperty('exception')
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  })

  it('reads the axial extent of a cylinder face and a cone face', () => {
    for (const kind of ['cylinder', 'cone'] as const) {
      const scope = new DisposeScope()
      const table = new HandleTable()
      try {
        const repo = new Repository()
        let shape: OccShape
        if (kind === 'cylinder') {
          shape = makeCylinderWithFaces(oc!, scope, [0, 0, 0], [0, 0, 1], 5, 10).shape
        } else {
          shape = makeCone(oc!, scope, [0, 0, 0], [0, 0, 1], 5, 2, 10)
        }
        const part: PartSolid = {
          id: 'body_cyl', created_by: 'ex_c', modified_by: [],
          shape: table.register(shape, 'ex_c'), sketch_id: 'sk_c', brep_diff: null, profile_queries: [],
        }
        const faceType = kind === 'cylinder' ? 'cylinderface' : 'coneface'
        const faceIndex = faceIndexOfType(oc!, scope, shape, faceType)
        repo.register('pick', {
          type: faceType, body_id: 'body_cyl', face_index: faceIndex,
          surface_frame: { origin: [0, 0, 0], axis: [0, 0, 1] },
        })
        const store: PartStore = { body_cyl: part }
        const result = solveTransform(oc!, scope, table, {
          id: 'tr1', kind: 'transform',
          transform: {
            bodies: ['body_cyl'], operation: 'new', kind: 'directive_length',
            direction_query: '@pick',
          },
        }, repo, store)
        expect(result.status, `cylinder/cone ${kind}: ${String(result.exception)}`).toBe('ok')
        const sourceBox = bboxOf(oc!, scope, table, store.body_cyl)
        const copyBox = bboxOf(oc!, scope, table, store[result.body_id as string])
        // The face's free-end sense may point either way along Z; the length is
        // the face's axial extent (10), and the cross-section does not move.
        expect(Math.abs(copyBox[2] - sourceBox[2])).toBeCloseTo(10, 4)
        expect(copyBox[0]).toBeCloseTo(sourceBox[0], 4)
        expect(copyBox[1]).toBeCloseTo(sourceBox[1], 4)
        expect(copyBox[3]).toBeCloseTo(sourceBox[3], 4)
        expect(copyBox[4]).toBeCloseTo(sourceBox[4], 4)
      } finally {
        table.disposeAll()
        scope.dispose()
      }
    }
  })
})
