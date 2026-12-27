// @vitest-environment node
//
// The two endings of a projection that loses its source, through the headless
// session and the real kernel: one that ever had geometry stays where it was
// with everything built on it, one that never had any removes itself, and a
// journal replay of the removal reaches the same document.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect } from 'vitest'
import { createHeadlessPart } from '../headlessPart'
import { runHeadless } from '../headlessOps'
import { createDriveJournal, type CommandJournal } from '../journal'
import { replayJournal } from '../replay'
import { authoredHashOf, docHashOf } from '../docHash'
import type { ScriptStep } from '../scriptRunner'
import { brokenProjections } from '@/utils/core/brokenProjections'
import { makeAncestryQuery } from '@/kernel/query'
import { loadOcc } from '@/kernel/occ/loadOcc'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import type { EdgeData, Mutation, PartDoc, SketchFeature } from '@/types/cad'
import {
  BOX_EXTRUDE_ID, BOX_PART_ID, oc, projectionBaseDoc, projectionTestHarness, sketchOut, solveBytes,
} from '@/kernel/features/__tests__/projectionRealSupport'

const { h, base } = projectionTestHarness()

if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}

type Dead = ReturnType<typeof sketchOut> & {
  projection_dormant?: string[]
  projection_unpositioned?: string[]
  projection_empty?: string[]
}

const DELETE_BOX: ScriptStep = { mutation: { type: 'delete_feature', featureId: BOX_EXTRUDE_ID } }

function sketchIn(doc: PartDoc | null, id = 'skP'): SketchFeature {
  const feature = doc?.features?.find(f => f.id === id)
  if (feature?.kind !== 'sketch') throw new Error(`no sketch ${id}`)
  return feature
}

/** The base document plus one hand-written sketch, unsolved. */
function docWith(sketch: Record<string, unknown>, ...more: unknown[]): PartDoc {
  const doc = projectionBaseDoc()
  doc.features!.push({ id: 'skP', kind: 'sketch', label: 'P', plane: '@builtin_plane_front', ...sketch } as never)
  doc.features!.push(...more as never[])
  return doc
}

function part(doc: PartDoc, journal?: CommandJournal) {
  return createHeadlessPart({ doc: structuredClone(doc), docId: 'auto-cleanup', ...(journal && { journal }) })
}

const solve = (doc: PartDoc | null): Dead =>
  sketchOut(h, h.run(doc as unknown as Record<string, unknown>), 'skP') as Dead

/** Solve the document live, delete the box, and return both documents. */
async function loseSource(doc: PartDoc) {
  const session = part(doc)
  await session.run([])
  const live = structuredClone(session.getDoc()!)
  const outcome = await session.run([DELETE_BOX])
  expect(outcome.ok).toBe(true)
  return { session, live, dead: session.getDoc()! }
}

/** Undo the delete: the link resumes, `ids` are held again and the red ends. */
async function expectResumes(session: ReturnType<typeof part>, ids: string[]): Promise<void> {
  expect(session.session.undo()).toBe(true)
  await session.solve.flush()
  const back = solve(session.getDoc())
  expect(back.projection_errors).toBeUndefined()
  expect(back.projection_dormant).toBeUndefined()
  expect(Object.keys(back.geometry ?? {})).toEqual(expect.arrayContaining(ids))
  expect(back.status).toBe('fully_constrained')
  expect(sketchIn(session.getDoc()).constraints!.some(c => c.dormant)).toBe(false)
  expect(brokenProjections(sketchIn(session.getDoc()), back)).toEqual([])
}

describe.skipIf(!oc || !solveBytes)('a projection that had geometry stays', () => {
  it('keeps an edge with its dimension and the extrude on it, and resumes on undo', async () => {
    const { geometry } = base()
    // The projected top edge closes a rectangle with three drawn lines.
    const doc = docWith({
      entities: ['edge', 'r', 't', 'l'].map(id => ({ id, kind: 'line' })),
      initial: { edge: [0, 10, 40, 10], r: [40, 10, 40, 25], t: [40, 25, 0, 25], l: [0, 25, 0, 10] },
      constraints: [
        { id: 'p1', kind: 'projection', target: '$edge', source: geometry.topFrontEdge },
        { id: 'c1', kind: 'coincident', a: '$edgeend', b: '$rstart' },
        { id: 'c2', kind: 'coincident', a: '$rend', b: '$tstart' },
        { id: 'c3', kind: 'coincident', a: '$tend', b: '$lstart' },
        { id: 'c4', kind: 'coincident', a: '$lend', b: '$edgestart' },
        { id: 'c5', kind: 'vertical', target: '$r' },
        { id: 'c6', kind: 'horizontal', target: '$t' },
        { id: 'd1', kind: 'length', target: '$r', value: 15 },
      ],
    }, {
      id: 'exP', kind: 'extrude', label: 'On it',
      extrude: { sketch: '@skP', direction: 'normal', distance: 5, operation: 'new' },
    })
    const { session, live, dead } = await loseSource(doc)

    expect(sketchIn(dead).constraints!.map(c => c.id)).toEqual(sketchIn(live).constraints!.map(c => c.id))
    expect(sketchIn(dead).initial!.edge).toEqual(sketchIn(live).initial!.edge)
    const out = solve(dead)
    expect(out.projection_dormant).toEqual(['p1'])
    expect(out.projection_empty).toBeUndefined()
    expect(brokenProjections(sketchIn(dead), out).map(b => b.entityIds)).toEqual([['edge']])
    expect(session.solveStatuses().exP).toBe('ok')
    expect(session.removalNotes()).toEqual([])

    // The source returns: the link resumes and the red ends.
    expect(session.session.undo()).toBe(true)
    await session.solve.flush()
    const back = solve(session.getDoc())
    expect(back.projection_errors).toBeUndefined()
    expect(brokenProjections(sketchIn(session.getDoc()), back)).toEqual([])
  }, 180_000)

  it('keeps a point that sits exactly on the origin', async () => {
    const { result } = base()
    const boxPart = h.part(result, BOX_PART_ID)
    const edges = boxPart.edges as EdgeData[]
    // The box edge along world y through the origin: end on, seen from Top.
    const at = edges.findIndex(e => e.kind === 'line'
      && [e.start[0], e.start[2], e.end[0], e.end[2]].every(v => Math.abs(v) < 1e-6))
    const { session, dead } = await loseSource(docWith({
      plane: '@builtin_plane_top',
      entities: [{ id: 'pt', kind: 'point' }],
      constraints: [{
        id: 'p1', kind: 'projection', target: '$pt', source: (boxPart.edge_queries as string[])[at],
      }],
    }))
    expect(sketchIn(dead).initial!.pt.map(v => v + 0)).toEqual([0, 0])
    expect(sketchIn(dead).constraints!.map(c => c.id)).toEqual(['p1'])
    expect(solve(dead).projection_unpositioned).toBeUndefined()
    await expectResumes(session, ['pt'])
  }, 180_000)

  it('keeps a face outline', async () => {
    const { geometry } = base()
    const session = part(projectionBaseDoc())
    expect((await session.run([
      { mutation: { type: 'add_sketch', featureId: 'skP', label: 'P', plane: '@builtin_plane_top' } },
      { mutation: { type: 'add_projected_entity', featureId: 'skP', source: geometry.topFace } },
    ])).ok).toBe(true)
    expect((await session.run([DELETE_BOX])).ok).toBe(true)
    const dead = sketchIn(session.getDoc())
    expect(dead.constraints).toHaveLength(1)
    const memberIds = Object.values(dead.constraints![0].members!)
    const [broken] = brokenProjections(dead, solve(session.getDoc()))
    expect(broken.entityIds.sort()).toEqual([...memberIds].sort())
    await expectResumes(session, memberIds)
    expect(sketchIn(session.getDoc()).constraints![0].members).toEqual(dead.constraints![0].members)
  }, 180_000)

  it('keeps one that only ever solved in an overconstrained sketch', async () => {
    const { geometry } = base()
    const { session, live, dead } = await loseSource(docWith({
      entities: [{ id: 'edge', kind: 'line' }, { id: 'f', kind: 'line' }],
      initial: { f: [0, 0, 5, 0] },
      constraints: [
        { id: 'p1', kind: 'projection', target: '$edge', source: geometry.topFrontEdge },
        { id: 'd1', kind: 'length', target: '$f', value: 5 },
        { id: 'd2', kind: 'length', target: '$f', value: 9 },
      ],
    }))
    expect(session.solveStatuses().skP).toBe('overconstrained')
    // Only the projection's own params are stored, never the compromise.
    expect(sketchIn(live).initial!.f).toEqual([0, 0, 5, 0])
    expect(sketchIn(live).initial!.edge).toHaveLength(4)
    expect(sketchIn(dead).initial!.edge).toEqual(sketchIn(live).initial!.edge)
    expect(sketchIn(dead).constraints!.map(c => c.id)).toContain('p1')
  }, 180_000)

  it('keeps one whose stored block belongs to another kind', async () => {
    const { geometry } = base()
    const doc = docWith({
      entities: [{ id: 'edge', kind: 'line' }], initial: { edge: [3, 4] },
      constraints: [{ id: 'p1', kind: 'projection', target: '$edge', source: geometry.topFrontEdge }],
    })
    doc.features = doc.features!.filter(f => f.id !== BOX_EXTRUDE_ID)
    const out = solve(doc)
    expect(out.projection_unpositioned).toEqual(['p1'])
    expect(out.projection_empty).toBeUndefined()
    const session = part(doc)
    await session.run([])
    expect(sketchIn(session.getDoc()).constraints!.map(c => c.id)).toEqual(['p1'])
  }, 180_000)
})

describe.skipIf(!oc || !solveBytes)('a projection without geometry stays while it may still get some', () => {
  const idsAfterRun = async (doc: PartDoc) => {
    const session = part(doc)
    await session.run([])
    return { session, ids: sketchIn(session.getDoc()).constraints!.map(c => c.id) }
  }
  const lines = (...ids: string[]) => ids.map(id => ({ id, kind: 'line' }))

  it('a local source that is itself a projection listed later', async () => {
    const { geometry } = base()
    const { session, ids } = await idsAfterRun(docWith({
      entities: lines('e1', 'e2'),
      constraints: [
        { id: 'p1', kind: 'projection', target: '$e1', source: '$e2' },
        { id: 'p2', kind: 'projection', target: '$e2', source: geometry.topFrontEdge },
      ],
    }))
    expect(ids).toEqual(['p1', 'p2'])
    const { e1, e2 } = sketchIn(session.getDoc()).initial!
    expect(e1).toEqual(e2)
  }, 180_000)

  it('a local source without a stored block', async () => {
    const { ids } = await idsAfterRun(docWith({
      entities: [{ id: 'e1', kind: 'circle' }, { id: 'l0', kind: 'circle' }],
      constraints: [{ id: 'p1', kind: 'projection', target: '$e1', source: '$l0' }],
    }))
    expect(ids).toEqual(['p1'])
  }, 180_000)

  it('a face whose members are stored, though its cast is not', async () => {
    const { geometry } = base()
    const doc = docWith({
      entities: [], constraints: [
        { id: 'p1', kind: 'projection', source: geometry.frontFace, members: { t: 'p1.m' } },
      ],
    })
    doc.features = doc.features!.filter(f => f.id !== BOX_EXTRUDE_ID)
    expect((await idsAfterRun(doc)).ids).toEqual(['p1'])
  }, 180_000)

  // The box is in the document in every one of these; it only is not built.
  it.each([
    ['threw', { extrude: { sketch: '@missing', distance: 10, direction: 'normal', operation: 'new' } }],
    ['is suppressed', { suppressed: true }],
    ['misses its file', { kind: 'import_step', extrude: undefined, file_id: 'f_missing' }],
  ])('a source feature that %s', async (_what, change) => {
    const { geometry } = base()
    const doc = docWith({
      entities: lines('edge'),
      constraints: [
        { id: 'p1', kind: 'projection', target: '$edge', source: geometry.topFrontEdge },
        { id: 'p2', kind: 'projection', source: geometry.frontFace },
      ],
    })
    doc.features = doc.features!.map(f => (f.id === BOX_EXTRUDE_ID ? { ...f, ...change } as never : f))
    const { session, ids } = await idsAfterRun(doc)
    expect(['exception', 'suppressed']).toContain(session.solveStatuses()[BOX_EXTRUDE_ID])
    expect(ids).toEqual(['p1', 'p2'])
    expect(solve(session.getDoc()).projection_errors).toEqual(['p1', 'p2'])
  }, 180_000)

  it('a derived part whose source could not be read', async () => {
    const doc = docWith({
      entities: lines('edge'),
      constraints: [{
        id: 'p1', kind: 'projection', target: '$edge',
        // The copy names its host feature and keeps its own document's profile.
        source: makeAncestryQuery(
          ['@u|e_1', '@dv1', '@body_dv1_origin_body_exS', '@skS/l0'], 'straightedge'),
      }],
    })
    doc.features!.splice(0, 4, {
      id: 'dv1', kind: 'derive_part', label: 'Copy', derive_part: { source: 'elsewhere' },
    } as never)
    const { session, ids } = await idsAfterRun(doc)
    expect(session.solveStatuses().dv1).toBe('exception')
    expect(ids).toEqual(['p1'])
  }, 180_000)

  // The projected edge is empty and its box is gone, but its dimension's name is
  // still read, so the row is held back.
  function heldDoc(): PartDoc {
    const { geometry } = base()
    const doc = docWith({
      entities: lines('l0', 'edge'),
      initial: { l0: [0, 0, 5, 0] },
      constraints: [
        { id: 'c0', kind: 'horizontal', target: '$l0' },
        { id: 'd0', kind: 'length', target: '$l0', value: 9 },
        { id: 'p1', kind: 'projection', target: '$edge', source: geometry.topFrontEdge },
        // Between the two lines: a length on the placeholder itself cannot be met.
        { id: 'd1', kind: 'point_distance', a: '$l0start', b: '$edgestart', value: 5, name: 'width' },
      ],
    }, { id: 'v1', kind: 'variable', label: 'twice', variable: { expression: 'width * 2' } })
    doc.features = doc.features!.filter(f => f.id !== BOX_EXTRUDE_ID)
    return doc
  }

  it('one whose dimension name is still read, and the sketch around it is stored', async () => {
    const { session, ids } = await idsAfterRun(heldDoc())
    expect(ids).toEqual(['c0', 'd0', 'p1', 'd1'])
    expect(session.removalNotes()).toEqual([])
    expect(session.solveStatuses().skP).toBe('underconstrained')
    const [x0, , x1] = sketchIn(session.getDoc()).initial!.l0
    expect(Math.abs(x1 - x0)).toBeCloseTo(9, 5)

    // Nothing reads the name any more: now it goes.
    expect((await session.run([{ mutation: { type: 'delete_feature', featureId: 'v1' } }])).ok).toBe(true)
    expect(sketchIn(session.getDoc()).constraints!.map(c => c.id)).toEqual(['c0', 'd0'])
    expect(session.removalNotes()).toHaveLength(1)
  }, 180_000)

  it('a replay stores the sketch around a held-back row as the recording did', async () => {
    const start = heldDoc()
    const journal = createDriveJournal(start)
    const recorded = part(start, journal)
    expect((await recorded.run([
      { mutation: { type: 'rename_feature', featureId: 'skP', label: 'Renamed' } as Mutation },
    ])).ok).toBe(true)
    const repro = journal.repro()!
    const fresh = part(repro.doc as PartDoc)
    const replay = await replayJournal(repro, fresh.session, () => fresh.solve.flush().then(() => undefined))
    expect(replay.ok).toBe(true)
    expect(fresh.getDoc()).toEqual(recorded.getDoc())
    expect(replay.finalHash).toBe(docHashOf(recorded.getDoc()!))
  }, 180_000)
})

describe.skipIf(!oc || !solveBytes)('a projection that never had geometry goes', () => {
  // Written by hand and never solved before the box goes, so neither ever had
  // a position or a cast.
  function emptyDoc(): PartDoc {
    const { geometry } = base()
    return docWith({
      entities: [{ id: 'l0', kind: 'line' }, { id: 'edge', kind: 'line' }],
      initial: { l0: [0, 0, 5, 0] },
      constraints: [
        { id: 'c0', kind: 'horizontal', target: '$l0' },
        { id: 'p1', kind: 'projection', target: '$edge', source: geometry.topFrontEdge },
        { id: 'c1', kind: 'coincident', a: '$l0end', b: '$edgestart' },
        { id: 'p2', kind: 'projection', source: geometry.frontFace },
      ],
    })
  }

  it('single and face, with element and constraints, after one run and with no undo entry', async () => {
    const session = part(emptyDoc())
    expect((await session.run([DELETE_BOX])).ok).toBe(true)
    const after = sketchIn(session.getDoc())
    const before = sketchIn(emptyDoc())
    expect(after.entities).toEqual([before.entities![0]])
    expect(JSON.stringify(after.constraints)).toBe(JSON.stringify([before.constraints![0]]))
    // The line that was tied to the empty element keeps its authored place: the
    // placeholder's pull on it is not stored.
    expect(after.initial).toEqual({ l0: [0, 0, 5, 0] })
    expect(session.removalNotes()).toEqual([{
      ids: ['skP'],
      text: 'Removed Projection 1 and Projection 2: their sources are gone and they had no geometry.',
    }])
    // The published solve describes the shorter sketch.
    expect(solve(session.getDoc()).projection_errors).toBeUndefined()

    // One entry, the delete: undoing it brings rows and source back together.
    expect(session.session.undo()).toBe(true)
    await session.solve.flush()
    expect(sketchIn(session.getDoc()).constraints!.map(c => c.id)).toEqual(['c0', 'p1', 'c1', 'p2'])
    expect(session.session.undo()).toBe(false)
  }, 180_000)

  it('alone, when another projection holds the same element, which then takes over', async () => {
    const { geometry } = base()
    const doc = docWith({
      entities: [{ id: 'edge', kind: 'line' }],
      constraints: [
        { id: 'p1', kind: 'projection', target: '$edge', source: '@sk_gone/l9' },
        { id: 'p2', kind: 'projection', target: '$edge', source: geometry.topFrontEdge },
      ],
    })
    const session = part(doc)
    await session.run([])
    const after = sketchIn(session.getDoc())
    expect(after.constraints!.map(c => c.id)).toEqual(['p2'])
    expect(after.entities!.map(e => e.id)).toEqual(['edge'])
    expect(after.initial!.edge).toHaveLength(4)
    expect(solve(session.getDoc()).projection_errors).toBeUndefined()
    expect(session.removalNotes()).toHaveLength(1)
  }, 180_000)

  it('not on the solve of a drag, but on the one after it', async () => {
    const doc = emptyDoc()
    doc.features = doc.features!.filter(f => f.id !== BOX_EXTRUDE_ID)
    const session = part(doc)
    // A script cannot drag, but a replayed browser journal can.
    expect(session.session.execute({
      type: 'move_vertex', featureId: 'skP', entityId: 'l0', vertexKey: 'start', to: [0, 1],
    } as Mutation).ok).toBe(true)
    await session.solve.flush()
    expect(session.solveStatuses().skP).toBeDefined()
    expect(sketchIn(session.getDoc()).constraints!.map(c => c.id)).toEqual(['c0', 'p1', 'c1', 'p2'])
    await session.run([{ mutation: { type: 'rename_feature', featureId: 'skP', label: 'Renamed' } as Mutation }])
    expect(sketchIn(session.getDoc()).constraints!.map(c => c.id)).toEqual(['c0'])
  }, 180_000)

  it('the reply carries the notice and no projection warning', async () => {
    const reply = await runHeadless({ doc: emptyDoc(), steps: [DELETE_BOX] })
    const notes = JSON.stringify(reply.notes)
    expect(notes).toContain('Removed Projection 1 and Projection 2')
    expect(JSON.stringify(reply.features.filter(row => row.id === 'skP'))).not.toMatch(/did not resolve/)
  }, 180_000)

  it('a journal replay reaches the same document and hash', async () => {
    const start = emptyDoc()
    start.features = start.features!.filter(f => f.id !== BOX_EXTRUDE_ID)
    const journal = createDriveJournal(start)
    const recorded = part(start, journal)
    expect((await recorded.run([
      { mutation: { type: 'rename_feature', featureId: 'skP', label: 'Renamed' } as Mutation },
    ])).ok).toBe(true)
    expect(sketchIn(recorded.getDoc()).constraints!.map(c => c.id)).toEqual(['c0'])

    const repro = journal.repro()!
    const fresh = part(repro.doc as PartDoc)
    const replay = await replayJournal(repro, fresh.session, () => fresh.solve.flush().then(() => undefined))
    expect(replay.steps.map(step => step.ok)).toEqual([true, true])
    expect(fresh.getDoc()).toEqual(recorded.getDoc())
    expect(replay.finalHash).toBe(docHashOf(recorded.getDoc()!))
  }, 180_000)

  it('a replay that solves the projections while they still resolve removes the same rows', async () => {
    const start = emptyDoc()
    const journal = createDriveJournal(start)
    const recorded = part(start, journal)
    // The first step touches nothing of the projection. The recording solves
    // only after the delete; the replay solves after every entry, so it sees
    // the projections resolve once and still has to lose them.
    expect((await recorded.run([
      { mutation: { type: 'rename_feature', featureId: 'skP', label: 'Renamed' } as Mutation },
      DELETE_BOX,
    ])).ok).toBe(true)
    const repro = journal.repro()!
    expect(repro.journal.map(entry => (entry.payload as Mutation).type))
      .toEqual(['rename_feature', 'delete_feature', 'remove_dangling_content'])

    const fresh = part(repro.doc as PartDoc)
    const replay = await replayJournal(repro, fresh.session, () => fresh.solve.flush().then(() => undefined))
    expect(replay.steps.filter(step => !step.ok)).toEqual([])
    expect(replay.ok).toBe(true)
    // The authored document is the same. The baked part is not, with or without
    // this removal: the free line was solved against the edge while it lived.
    expect(authoredHashOf(fresh.getDoc()!)).toBe(authoredHashOf(recorded.getDoc()!))
    // The hold ends with the replay.
    expect(fresh.session.emptyProjectionPolicy()).toBe('remove')
  }, 180_000)

  it('a face goes with the constraints on its members, also in a replay that knows the members', async () => {
    const { geometry } = base()
    const faceDoc = (...rows: unknown[]) => docWith({
      entities: [{ id: 'l0', kind: 'line' }],
      initial: { l0: [0, 0, 5, 0] },
      constraints: [{ id: 'p1', kind: 'projection', source: geometry.frontFace }, ...rows],
    })
    // Member ids follow from the face, so a solve of the same row tells them.
    const probe = part(faceDoc())
    await probe.run([])
    const [member] = Object.values(sketchIn(probe.getDoc()).constraints![0].members!)

    const start = faceDoc({ id: 'c1', kind: 'parallel', a: '$l0', b: `$${member}` })
    const journal = createDriveJournal(start)
    const recorded = part(start, journal)
    expect((await recorded.run([
      { mutation: { type: 'rename_feature', featureId: 'skP', label: 'Renamed' } as Mutation },
      DELETE_BOX,
    ])).ok).toBe(true)
    expect(sketchIn(recorded.getDoc()).constraints).toEqual([])

    const repro = journal.repro()!
    const fresh = part(repro.doc as PartDoc)
    const replay = await replayJournal(repro, fresh.session, () => fresh.solve.flush().then(() => undefined))
    expect(replay.steps.filter(step => !step.ok)).toEqual([])
    expect(replay.ok).toBe(true)
    expect(authoredHashOf(fresh.getDoc()!)).toBe(authoredHashOf(recorded.getDoc()!))
  }, 180_000)
})
