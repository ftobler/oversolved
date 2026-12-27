// @vitest-environment node
//
// The reported document (bugreports/20261213_0211_dangling_projection_on_sketch
// _5_7_8_9.md, sketch 8)  trimmed to what reproduces it: one face projection
// that is dormant with nothing cast, three single-edge projections whose
// sources are gone, and three constraints left naming the face's phantom member
// ids. Solving reports the dangling face; the Clean up plan Part.tsx derives
// removes that face and the three phantom rows in one undoable mutation. The
// three edges still have geometry, so their broken links stay and keep warning.

import { describe, it, expect, beforeEach } from 'vitest'
import { createDocSession, type DocSession } from '@/session/DocSession'
import { createFakeSolveScheduler } from '@/session/__tests__/fakeSolveScheduler'
import { solveSketch, setSketchSolver, resetSketchSolver } from '@/kernel/features/sketch'
import { deriveMemberIds } from '@/kernel/features/projectionMembers'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { danglingCleanupPlan, hasDanglingContentInDoc } from '../solveResult'
import type { Repository } from '@/kernel/query'
import type { PartSolid } from '@/kernel/types3d'
import type { FaceBoundaryLookup } from '@/kernel/features/faceBoundary'
import type { PartDoc, SketchData, SketchFeature } from '@/types/cad'

type Dict = Record<string, unknown>

const solveBytes = loadSolver()

const SK = 'sk8'
const FACE = 'proj_80dc1465'
const FACE_TOKENS = ['u|e_0c8b635d0ad694ec', 'u|e_2aeaa5ec16873ab5', 'u|e_a4e5d9c9d5252c51', 'u|e_f1c15d8348085612']
const MEMBERS = deriveMemberIds(FACE, FACE_TOKENS)
const LINES = ['czHyDwe647PTzpYU', 'Rci7dnP49bzsM798', '2HrqgbY-3VyCBOuP', '23g4GOCN6ALsXcrS']

const parts = {} as Record<string, PartSolid>
const deadRepo = { query: () => null, elements: new Map() } as unknown as Repository
const noBoundary: FaceBoundaryLookup = () => null

function fixtureDoc(): PartDoc {
  return {
    version: 10,
    kind: 'part',
    features: [{
      id: SK,
      kind: 'sketch',
      label: 'sketch 8',
      plane: '@builtin_plane_front',
      initial: {
        [LINES[0]]: [-29, 13, -29, -13],
        [LINES[1]]: [29, -13, -29, -13],
        [LINES[2]]: [-29, 13, 29, 13],
        [LINES[3]]: [-18, -13, -18, 13],
      },
      entities: LINES.map(id => ({ id, kind: 'line' })),
      constraints: [
        // The reported stuck row: a face with a member map, dormant, no cast.
        { id: FACE, kind: 'projection', source: '?face', members: { ...MEMBERS }, dormant: true },
        // Three single-edge projections whose body sources are gone. Their
        // held entities keep their last position, so the cleanup leaves them.
        { id: `proj_${LINES[0]}`, kind: 'projection', target: `$${LINES[0]}`, source: '?edge;gone', dormant: true },
        { id: `proj_${LINES[1]}`, kind: 'projection', target: `$${LINES[1]}`, source: '?edge;gone', dormant: true },
        { id: `proj_${LINES[2]}`, kind: 'projection', target: `$${LINES[2]}`, source: '?edge;gone', dormant: true },
        // The three phantom rows: each names a member id that exists nowhere
        // because the face has no cast.
        { id: 'c_coincident_Kz9WVhJl', kind: 'coincident', a: `$${LINES[3]}start`, b: `$${MEMBERS[FACE_TOKENS[2]]}` },
        { id: 'c_coincident_dwdbRb26', kind: 'coincident', a: `$${LINES[3]}end`, b: `$${MEMBERS[FACE_TOKENS[3]]}` },
        {
          id: 'c_line_distance_tAIK5pbV',
          kind: 'line_distance',
          a: `$${MEMBERS[FACE_TOKENS[1]]}`,
          b: `$${LINES[3]}`,
          value: 11,
          pos: [-1.210488, 50.468707],
          sign: 1,
        },
        // A real row on real geometry: the cleanup keeps it.
        { id: 'c_vertical_LLjhoGpB', kind: 'vertical', target: `$${LINES[3]}` },
      ],
    }],
  } as unknown as PartDoc
}

function sketchOf(doc: PartDoc): SketchFeature {
  const feature = doc.features?.find(candidate => candidate.id === SK)
  if (feature?.kind !== 'sketch') throw new Error('the fixture sketch is missing')
  return feature
}

function sessionOnto(doc: PartDoc): DocSession {
  const cell: { current: PartDoc | null } = { current: doc }
  const solveResults = { current: {} as Record<string, SketchData> }
  return createDocSession({
    cloneDoc: source => structuredClone(source),
    doc: { get: () => cell.current, set: next => { cell.current = next } },
    solve: createFakeSolveScheduler<PartDoc>(),
    solveResults: { get: () => solveResults.current, set: next => { solveResults.current = next } },
    editorFacts: () => ({ editingFeatureId: null, rollbackPosition: null }),
    dirtyFacts: () => ({ dirty: false, saves: 0, savedHash: null }),
  })
}

function constraintIds(feature: SketchFeature): string[] {
  return (feature.constraints ?? []).map(constraint => constraint.id)
}

describe.skipIf(!solveBytes)('the reported dangling face projection', () => {
  beforeEach(() => {
    resetSketchSolver()
    if (solveBytes) setSketchSolver(solveBytes)
  })

  it('warns on the uncast face and drops the phantom member rows', () => {
    const out = solveSketch(sketchOf(fixtureDoc()) as unknown as Dict, deadRepo, parts, {}, noBoundary)
    expect(out.projection_dormant).toContain(FACE)
    expect(out.projection_unpositioned).toContain(FACE)
    expect(out.solver_warning).toContain(
      'did not resolve and nothing was cast, so it adds no geometry; Clean up removes it',
    )
    expect(out.dropped_constraints?.map(dropped => dropped.id)).toEqual([
      'c_coincident_Kz9WVhJl',
      'c_coincident_dwdbRb26',
      'c_line_distance_tAIK5pbV',
    ])
  })

  it('removes the dead face in one undoable mutation and leaves the edges', () => {
    // The session reconciles into the object it was opened on, so keep an
    // untouched copy for the undo comparison.
    const expected = fixtureDoc()
    const original = structuredClone(expected)
    const out = solveSketch(sketchOf(original) as unknown as Dict, deadRepo, parts, {}, noBoundary)
    const plan = danglingCleanupPlan(out)
    expect(plan.projections).toEqual(expect.arrayContaining([FACE]))
    expect(plan.constraints).toEqual([
      'c_coincident_Kz9WVhJl',
      'c_coincident_dwdbRb26',
      'c_line_distance_tAIK5pbV',
    ])

    // The same answer Part.tsx's Clean up action reads before it fires.
    expect(hasDanglingContentInDoc(original, { [SK]: plan })).toBe(true)

    const session = sessionOnto(original)
    expect(session.execute({ type: 'remove_dangling_content', features: { [SK]: plan } }).ok).toBe(true)
    const cleaned = session.getDoc() as PartDoc
    const edges = LINES.slice(0, 3).map(id => `proj_${id}`)
    expect(constraintIds(sketchOf(cleaned))).toEqual([...edges, 'c_vertical_LLjhoGpB'])

    // Re-solve: only the edges are left to report, and nothing to clean up.
    const after = solveSketch(sketchOf(cleaned) as unknown as Dict, deadRepo, parts, {}, noBoundary)
    expect(after.projection_errors).toEqual(edges)
    expect(after.projection_dormant).toEqual(edges)
    expect(after.projection_unpositioned).toBeUndefined()
    expect(after.dropped_constraints).toBeUndefined()
    expect(after.solver_warning ?? '').not.toContain('Clean up removes it')
    expect(after.status).toBe(out.status)
    expect(after.dof).toBe(out.dof)
    expect(hasDanglingContentInDoc(cleaned, { [SK]: danglingCleanupPlan(after) })).toBe(false)

    // One undo entry lands, and undo restores the reported document exactly.
    expect(session.inspect().history.undo).toHaveLength(1)
    expect(session.undo()).toBe(true)
    expect(session.getDoc()).toEqual(expected)
    expect(session.inspect().history.undo).toHaveLength(0)
  })
})
