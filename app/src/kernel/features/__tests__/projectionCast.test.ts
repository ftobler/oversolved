// @vitest-environment node
//
// A projection keeps the geometry its source last resolved to. When the source
// dies the solve lowers that cast as ordinary free geometry and the write-back
// marks the constraint dormant; a live source resolves again, re-pins the entity
// and clears the flag. The node tests use the real Rust solver with stub
// repositories, so the pinned/free difference shows in the sketch's dof.
import { describe, it, expect, beforeEach } from 'vitest'
import { solveSketch, setSketchSolver, resetSketchSolver } from '../sketch'
import { applyGeometryToFeature } from '@/utils/yamlMutations/solveResult'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import type { Repository } from '../../query'
import type { PartSolid } from '../../types3d'
import type { PartDoc, SketchFeature } from '@/types/cad'

type Dict = Record<string, unknown>

const solveBytes = loadSolver()

const CIRCLE: Dict = {
  type: 'edge', kind: 'circle', center: [3, 4, 0], radius: 5, axis: [0, 0, 1], x_axis: [1, 0, 0],
}

function stubRepo(payload: Dict | null): Repository {
  return { query: () => payload, elements: new Map() } as unknown as Repository
}

const liveRepo = () => stubRepo(CIRCLE)
const deadRepo = () => stubRepo(null)

const parts = {} as Record<string, PartSolid>

function heldFeature(): SketchFeature {
  return {
    id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
    entities: [{ id: 'c0', kind: 'circle' }],
    initial: {},
    constraints: [{ id: 'proj_c0', kind: 'projection', target: '$c0', source: '?edge;circle' }],
  } as unknown as SketchFeature
}

function docOf(feature: SketchFeature): PartDoc {
  return { version: 1, kind: 'part', features: [feature] } as unknown as PartDoc
}

describe.skipIf(!solveBytes)('a single-entity projection cast', () => {
  beforeEach(() => {
    resetSketchSolver()
    if (solveBytes) setSketchSolver(solveBytes)
  })

  it('keeps the last resolved geometry free while the source is dead and re-pins it on return', () => {
    const feature = heldFeature()
    const doc = docOf(feature)
    const first = solveSketch(feature, liveRepo(), parts)
    expect(first.projection_dormant).toBeUndefined()
    expect(first.dof).toBe(0)
    expect(applyGeometryToFeature(doc, 'sk1', first.geometry!, undefined, {
      resolvedKinds: first.resolved_kinds,
      projectionMembers: first.projection_members,
      dormant: first.projection_dormant ?? [],
    })).toBe(true)
    expect(feature.initial?.c0).toEqual([3, 4, 5])

    // The body is gone: the cast is still the sketch's geometry, now free.
    const dead = solveSketch(feature, deadRepo(), parts)
    expect(dead.projection_dormant).toEqual(['proj_c0'])
    expect(dead.geometry?.c0).toEqual([3, 4, 5])
    expect(dead.dof).toBeGreaterThan(first.dof ?? 0)
    expect(dead.solver_warning).toContain(
      'the geometry stays in the sketch as free geometry and the link resumes if the source returns',
    )
    expect(applyGeometryToFeature(doc, 'sk1', dead.geometry!, undefined, {
      resolvedKinds: dead.resolved_kinds,
      projectionMembers: dead.projection_members,
      dormant: dead.projection_dormant ?? [],
    })).toBe(true)
    expect(feature.constraints?.[0].dormant).toBe(true)

    // The settle stop rule: an identical dormant solve installs nothing.
    const repeat = solveSketch(feature, deadRepo(), parts)
    expect(applyGeometryToFeature(doc, 'sk1', repeat.geometry!, undefined, {
      resolvedKinds: repeat.resolved_kinds,
      projectionMembers: repeat.projection_members,
      dormant: repeat.projection_dormant ?? [],
    })).toBe(false)

    // The source returns: the entity resolves, is pinned again and dormant clears.
    const live = solveSketch(feature, liveRepo(), parts)
    expect(live.projection_dormant).toBeUndefined()
    expect(live.dof).toBe(0)
    expect(applyGeometryToFeature(doc, 'sk1', live.geometry!, undefined, {
      resolvedKinds: live.resolved_kinds,
      projectionMembers: live.projection_members,
      dormant: live.projection_dormant ?? [],
    })).toBe(true)
    expect(feature.constraints?.[0].dormant).toBeUndefined()
    expect(feature.initial?.c0).toEqual([3, 4, 5])
  })

  it('reports a never-positioned projection dormant with no cast geometry', () => {
    const feature = {
      id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'p1', kind: 'point' }],
      initial: {},
      constraints: [{ id: 'proj_p1', kind: 'projection', target: '$p1', source: '@missing/x' }],
    } as unknown as SketchFeature
    const out = solveSketch(feature, deadRepo(), parts)
    expect(out.projection_dormant).toEqual(['proj_p1'])
    expect(out.projection_unpositioned).toEqual(['proj_p1'])
    expect(out.geometry?.p1).toBeUndefined()
    expect(out.solver_warning).toContain(
      'the entity has no position yet and is left out of the profile',
    )
    const ids = ((out.topology as { edges?: Array<{ entity_id: string }> } | undefined)?.edges ?? [])
      .map(edge => edge.entity_id)
    expect(ids).not.toContain('p1')
  })
})
