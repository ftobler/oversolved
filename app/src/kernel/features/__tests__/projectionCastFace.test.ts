// @vitest-environment node
//
// A face projection keeps its last good boundary as `cast`, keyed by the same
// construction token as `members`. A source that dies lowers those rows as free
// geometry (the constraint is dormant); a live face still pins them, and a
// per-edge miss falls back to the cast row and keeps it pinned. The node tests
// run the real Rust solver against a stub face boundary and repository.
import { describe, it, expect, beforeEach } from 'vitest'
import {
  solveSketch, setSketchSolver, resetSketchSolver,
  pinProjectionTargets, prepareDragContext, probeRedundantConstraint, solveSketchDrag,
} from '../sketch'
import { applyGeometryToFeature } from '@/utils/yamlMutations/solveResult'
import { applyDeleteElements } from '@/utils/yamlMutations/sketch'
import { deriveMemberIds } from '../projectionMembers'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import type { Repository } from '../../query'
import type { PartSolid } from '../../types3d'
import type { FaceBoundaryLookup } from '../faceBoundary'
import type { FaceBoundaryEdge } from '../projectionMembers'
import type { PartDoc, SketchFeature } from '@/types/cad'

type Dict = Record<string, unknown>

const solveBytes = loadSolver()

const FACE_TOKEN = 'u|e_ffffffffffffffffffffffffffffffff'
const EDGE_TOKENS = ['a', 'b', 'c', 'd'].map(letter => `u|e_${letter.repeat(32)}`)
const ORPHAN_TOKEN = 'u|e_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'

function queryOf(token: string, type = 'straightedge'): string {
  const framed = `@${token}`
  return `?${framed.length.toString(16)};${framed}:${type}`
}

const FACE_QUERY = queryOf(FACE_TOKEN, 'flatface')

function edge(token: string): FaceBoundaryEdge {
  return { token, query: queryOf(token), kind: 'line' }
}

const EDGES = EDGE_TOKENS.map(edge)

const boundary: FaceBoundaryLookup = (source) => source === FACE_QUERY ? { edges: EDGES } : null
const noBoundary: FaceBoundaryLookup = () => null

/** A repository that resolves each member query to a distinct horizontal line;
 *  `missing` names queries that must fail this solve. */
function memberRepo(missing: readonly string[] = []): Repository {
  const payload: Dict = {}
  EDGES.forEach((entry, index) => {
    if (missing.includes(entry.query)) return
    payload[entry.query] = {
      type: 'straightedge', kind: 'line',
      start: [index * 10, 0, 0], end: [index * 10 + 5, 0, 0],
    }
  })
  return { query: (source: string) => payload[source] ?? null, elements: new Map() } as unknown as Repository
}

function faceFeature(): SketchFeature {
  return {
    id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
    entities: [],
    initial: {},
    constraints: [{ id: 'proj_face', kind: 'projection', source: FACE_QUERY }],
  } as unknown as SketchFeature
}

function docOf(feature: SketchFeature): PartDoc {
  return { version: 1, kind: 'part', features: [feature] } as unknown as PartDoc
}

const parts = {} as Record<string, PartSolid>

/** The first full solve and its write-back: the feature now holds members and
 *  the cast rows a miss would lower. */
function seeded(): { feature: SketchFeature; doc: PartDoc; ids: Record<string, string> } {
  const feature = faceFeature()
  const doc = docOf(feature)
  const out = solveSketch(feature, memberRepo(), parts, {}, boundary)
  expect(applyGeometryToFeature(doc, 'sk1', out.geometry!, undefined, {
    projectionMembers: out.projection_members,
    dormant: out.projection_dormant ?? [],
  })).toBe(true)
  return { feature, doc, ids: deriveMemberIds('proj_face', EDGE_TOKENS) }
}

function constraintOf(feature: SketchFeature) {
  const constraint = feature.constraints?.find(c => c.id === 'proj_face')
  if (constraint === undefined) throw new Error('no face projection')
  return constraint
}

describe.skipIf(!solveBytes)('a face projection cast', () => {
  beforeEach(() => {
    resetSketchSolver()
    if (solveBytes) setSketchSolver(solveBytes)
  })

  it('installs the cast rows matching members and installs nothing on a repeated solve', () => {
    const feature = faceFeature()
    const doc = docOf(feature)
    const out = solveSketch(feature, memberRepo(), parts, {}, boundary)
    const edit = { projectionMembers: out.projection_members, dormant: out.projection_dormant ?? [] }
    expect(applyGeometryToFeature(doc, 'sk1', out.geometry!, undefined, edit)).toBe(true)
    const constraint = constraintOf(feature)
    const cast = constraint.cast ?? {}
    expect(Object.keys(cast).sort()).toEqual([...EDGE_TOKENS].sort())
    for (const token of EDGE_TOKENS) {
      const row = out.projection_members!.proj_face.entities
        .find(entity => entity.id === constraint.members![token])
      expect(row).toBeDefined()
      expect(cast[token]).toEqual({ kind: row!.kind, params: row!.params })
    }
    expect(applyGeometryToFeature(doc, 'sk1', out.geometry!, undefined, edit)).toBe(false)
  })

  it('lowers the cast free on a miss and leaves it unchanged', () => {
    const { feature, doc, ids } = seeded()
    const before = structuredClone(constraintOf(feature).cast)
    const miss = solveSketch(feature, memberRepo(), parts, {}, noBoundary)
    expect(miss.projection_dormant).toEqual(['proj_face'])
    // A face that still holds its cast keeps its geometry on screen, so it is
    // dormant only, never unpositioned.
    expect(miss.projection_unpositioned).toBeUndefined()
    expect(miss.dof).toBeGreaterThan(0)
    expect(miss.solver_warning).toContain(
      'its cast boundary stays in the sketch as free geometry and the link follows the face again if it returns',
    )
    const report = miss.projection_members!.proj_face
    expect(report.entities).toHaveLength(EDGE_TOKENS.length)
    for (const token of EDGE_TOKENS) {
      const row = report.entities.find(entity => entity.id === ids[token])
      expect(row).toBeDefined()
      expect(row!.params).toEqual(before![token].params)
      expect(miss.geometry?.[ids[token]]).toEqual(before![token].params)
    }
    expect(applyGeometryToFeature(doc, 'sk1', miss.geometry!, undefined, {
      projectionMembers: miss.projection_members,
      dormant: miss.projection_dormant ?? [],
    })).toBe(true)
    expect(constraintOf(feature).cast).toEqual(before)
    expect(constraintOf(feature).dormant).toBe(true)

    const repeat = solveSketch(feature, memberRepo(), parts, {}, noBoundary)
    expect(applyGeometryToFeature(doc, 'sk1', repeat.geometry!, undefined, {
      projectionMembers: repeat.projection_members,
      dormant: repeat.projection_dormant ?? [],
    })).toBe(false)
  })

  it('reports a face with no cast as unpositioned and names the way out', () => {
    const feature = faceFeature()
    const out = solveSketch(feature, memberRepo(), parts, {}, noBoundary)
    expect(out.projection_dormant).toEqual(['proj_face'])
    expect(out.projection_unpositioned).toEqual(['proj_face'])
    expect(out.projection_members!.proj_face.entities).toEqual([])
    expect(out.solver_warning).toContain(
      'did not resolve and nothing was cast, so it adds no geometry; Clean up removes it',
    )
  })

  it('treats a cast row for an excluded member as nothing cast', () => {
    // The lowering draws no row for an excluded member, so its cast row alone
    // cannot keep the face on screen; the cleanup reads the same answer.
    const feature = faceFeature()
    const member = deriveMemberIds('proj_face', [EDGE_TOKENS[0]])
    feature.constraints = [{
      id: 'proj_face', kind: 'projection', source: FACE_QUERY,
      members: { [EDGE_TOKENS[0]]: member[EDGE_TOKENS[0]] },
      excluded: [EDGE_TOKENS[0]],
      cast: { [EDGE_TOKENS[0]]: { kind: 'line', params: [0, 0, 5, 0] } },
    }] as never
    const out = solveSketch(feature, memberRepo(), parts, {}, noBoundary)
    expect(out.projection_unpositioned).toEqual(['proj_face'])
    expect(out.projection_members!.proj_face.entities).toEqual([])
  })

  it('installs a resolving face cast on an overconstrained solve without baking geometry', () => {
    const feature = faceFeature()
    feature.entities = [{ id: 'u1', kind: 'point' }] as never
    feature.initial = { u1: [5, 5] }
    const doc = docOf(feature)
    const out = solveSketch(feature, memberRepo(), parts, {}, boundary)
    // `false` is the overconstrained write-back gate: the solver's compromise
    // must not move `initial`, but the cast is source geometry and installs.
    expect(applyGeometryToFeature(doc, 'sk1', { ...out.geometry!, u1: [9, 9] }, undefined, {
      projectionMembers: out.projection_members,
      dormant: out.projection_dormant ?? [],
    }, false)).toBe(true)
    expect(constraintOf(feature).cast).toBeDefined()
    expect(Object.keys(constraintOf(feature).cast ?? {})).toHaveLength(EDGE_TOKENS.length)
    expect(feature.initial).toEqual({ u1: [5, 5] })
  })

  it('moves a cast member under a new constraint, refreshes the cast and settles', () => {
    const { feature, doc, ids } = seeded()
    // Dormant first, so the cast is the free geometry a user would edit.
    const miss = solveSketch(feature, memberRepo(), parts, {}, noBoundary)
    applyGeometryToFeature(doc, 'sk1', miss.geometry!, undefined, {
      projectionMembers: miss.projection_members,
      dormant: miss.projection_dormant ?? [],
    })
    const memberId = ids[EDGE_TOKENS[0]]
    feature.entities = [...(feature.entities ?? []), { id: 'u1', kind: 'point' }]
    feature.initial = { ...(feature.initial ?? {}), u1: [50, 50] }
    feature.constraints = [
      ...(feature.constraints ?? []),
      { id: 'f1', kind: 'fixed', target: '$u1' },
      {
        id: 'c1', kind: 'coincident',
        a: { entity: 'u1', point: 'xy' },
        b: { entity: memberId, point: 'start' },
      },
    ] as never
    const moved = solveSketch(feature, memberRepo(), parts, {}, noBoundary)
    expect(moved.geometry?.[memberId][0]).toBeCloseTo(50, 5)
    expect(moved.geometry?.[memberId][1]).toBeCloseTo(50, 5)
    expect(applyGeometryToFeature(doc, 'sk1', moved.geometry!, undefined, {
      projectionMembers: moved.projection_members,
      dormant: moved.projection_dormant ?? [],
    })).toBe(true)
    const cast = constraintOf(feature).cast![EDGE_TOKENS[0]]
    expect(cast.params[0]).toBeCloseTo(50, 5)
    expect(cast.params[1]).toBeCloseTo(50, 5)

    const stable = solveSketch(feature, memberRepo(), parts, {}, noBoundary)
    expect(applyGeometryToFeature(doc, 'sk1', stable.geometry!, undefined, {
      projectionMembers: stable.projection_members,
      dormant: stable.projection_dormant ?? [],
    })).toBe(false)
  })

  it('drops an excluded token from the lowered rows and the cast', () => {
    const { feature, doc, ids } = seeded()
    constraintOf(feature).excluded = [EDGE_TOKENS[0]]
    const out = solveSketch(feature, memberRepo(), parts, {}, boundary)
    expect(out.projection_members!.proj_face.entities.map(entity => entity.id))
      .not.toContain(ids[EDGE_TOKENS[0]])
    expect(applyGeometryToFeature(doc, 'sk1', out.geometry!, undefined, {
      projectionMembers: out.projection_members,
      dormant: out.projection_dormant ?? [],
    })).toBe(true)
    expect(constraintOf(feature).cast?.[EDGE_TOKENS[0]]).toBeUndefined()
  })

  it('drops an orphan row on the next successful resolve', () => {
    const { feature, doc } = seeded()
    const constraint = constraintOf(feature)
    constraint.members = { ...constraint.members, [ORPHAN_TOKEN]: 'proj_face.orphan' }
    constraint.cast = {
      ...constraint.cast,
      [ORPHAN_TOKEN]: { kind: 'line', params: [0, 0, 1, 1] },
    }
    const out = solveSketch(feature, memberRepo(), parts, {}, boundary)
    expect(out.projection_members!.proj_face.orphans).toContain(ORPHAN_TOKEN)
    expect(applyGeometryToFeature(doc, 'sk1', out.geometry!, undefined, {
      projectionMembers: out.projection_members,
      dormant: out.projection_dormant ?? [],
    })).toBe(true)
    expect(constraintOf(feature).cast?.[ORPHAN_TOKEN]).toBeUndefined()
    // The live members still have their cast rows; the orphan id stays in
    // `members` so a returning edge gets it back.
    expect(Object.keys(constraintOf(feature).cast ?? {}).sort())
      .toEqual([...EDGE_TOKENS].sort())
  })

  it('does not re-emit a member deleted while the face is dormant', () => {
    const { feature, doc, ids } = seeded()
    const miss = solveSketch(feature, memberRepo(), parts, {}, noBoundary)
    applyGeometryToFeature(doc, 'sk1', miss.geometry!, undefined, {
      projectionMembers: miss.projection_members,
      dormant: miss.projection_dormant ?? [],
    })
    const token = EDGE_TOKENS[0]
    const memberId = ids[token]
    applyDeleteElements(doc, [`entity:sk1:${memberId}`])
    expect(constraintOf(feature).excluded).toContain(token)

    // The dormant lowering must honour `excluded`, not resurrect the cast row.
    const afterDelete = solveSketch(feature, memberRepo(), parts, {}, noBoundary)
    expect(afterDelete.projection_members!.proj_face.entities.map(entity => entity.id))
      .not.toContain(memberId)
    expect(afterDelete.geometry?.[memberId]).toBeUndefined()
    applyGeometryToFeature(doc, 'sk1', afterDelete.geometry!, undefined, {
      projectionMembers: afterDelete.projection_members,
      dormant: afterDelete.projection_dormant ?? [],
    })

    // A returning face still keeps the token excluded.
    const live = solveSketch(feature, memberRepo(), parts, {}, boundary)
    expect(live.projection_members!.proj_face.entities.map(entity => entity.id))
      .not.toContain(memberId)
    expect(constraintOf(feature).excluded).toContain(token)
    applyGeometryToFeature(doc, 'sk1', live.geometry!, undefined, {
      projectionMembers: live.projection_members,
      dormant: live.projection_dormant ?? [],
    })
    expect(constraintOf(feature).excluded).toContain(token)
    expect(constraintOf(feature).cast?.[token]).toBeUndefined()
  })

  it('drags a dormant cast member and persists the moved frame into the cast', () => {
    const { feature, doc, ids } = seeded()
    const miss = solveSketch(feature, memberRepo(), parts, {}, noBoundary)
    applyGeometryToFeature(doc, 'sk1', miss.geometry!, undefined, {
      projectionMembers: miss.projection_members,
      dormant: miss.projection_dormant ?? [],
    })
    const token = EDGE_TOKENS[0]
    const memberId = ids[token]
    const before = { ...constraintOf(feature).cast![token] }
    const derived = miss.projection_members!.proj_face.entities
    const ctx = prepareDragContext(feature, memberId, null, [0, 0], undefined, derived)
    expect(ctx).not.toBeNull()
    const dragged = solveSketchDrag(ctx!, ctx!.params0, [0, 0], [7, 3])
    expect(dragged).not.toBeNull()
    const moved = dragged!.geometry[memberId]
    expect(moved[0]).toBeCloseTo(before.params[0] + 7, 4)
    expect(moved[1]).toBeCloseTo(before.params[1] + 3, 4)
    // The drag moved the picked member, not its neighbours.
    for (const other of EDGE_TOKENS.slice(1)) {
      expect(dragged!.geometry[ids[other]]).toEqual(constraintOf(feature).cast![other].params)
    }
    // The write-back carries the drag frame into the cast, not only the preview.
    expect(applyGeometryToFeature(doc, 'sk1', dragged!.geometry, undefined, {
      projectionMembers: miss.projection_members,
      dormant: miss.projection_dormant ?? [],
    })).toBe(true)
    const after = constraintOf(feature).cast![token]
    expect(after.params[0]).toBeCloseTo(before.params[0] + 7, 4)
    expect(after.params[1]).toBeCloseTo(before.params[1] + 3, 4)
  })

  it('keeps a cast row pinned when one member edge fails on a live face', () => {
    const { feature, doc, ids } = seeded()
    const failing = memberRepo([EDGES[3].query])
    const out = solveSketch(feature, failing, parts, {}, boundary)
    expect(out.projection_dormant).toBeUndefined()
    expect(out.dof).toBe(0)
    const row = out.projection_members!.proj_face.entities.find(entity => entity.id === ids[EDGE_TOKENS[3]])
    expect(row).toBeDefined()
    expect(row!.params).toEqual(constraintOf(feature).cast![EDGE_TOKENS[3]].params)
    expect(out.solver_warning).toContain("a projected member's source did not resolve")
    expect(applyGeometryToFeature(doc, 'sk1', out.geometry!, undefined, {
      projectionMembers: out.projection_members,
      dormant: out.projection_dormant ?? [],
    })).toBe(false)
  })

  it('probes a dimension on a dormant cast member as a driver and drags it free', () => {
    const { feature } = seeded()
    const miss = solveSketch(feature, memberRepo(), parts, {}, noBoundary)
    applyGeometryToFeature(docOf(feature), 'sk1', miss.geometry!, undefined, {
      projectionMembers: miss.projection_members,
      dormant: miss.projection_dormant ?? [],
    })
    const memberId = deriveMemberIds('proj_face', EDGE_TOKENS)[EDGE_TOKENS[0]]
    const derived = miss.projection_members!.proj_face.entities
    feature.constraints = [
      ...(feature.constraints ?? []),
      { id: 'draft', kind: 'length', target: `$${memberId}`, value: 5 },
    ] as never

    // The dormant member is free, so its length is a driver, not a duplicate.
    expect(probeRedundantConstraint(feature, 'draft', undefined, derived)).toBe(false)

    const { pinnedIds } = pinProjectionTargets(feature)
    expect(pinnedIds).not.toContain(memberId)
    const ctx = prepareDragContext(feature, memberId, null, [0, 0], undefined, derived)
    expect(ctx).not.toBeNull()
    expect(ctx!.layout.some(layout => layout.id === memberId)).toBe(true)
  })
})
