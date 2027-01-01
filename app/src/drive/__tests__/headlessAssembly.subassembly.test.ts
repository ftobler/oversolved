// @vitest-environment node
//
// Headless sub-assemblies with the bundleSource seam (no OCC): a nested
// assembly solves as one rigid body, its reply rows name the child leaves,
// add_part accepts a bound assembly and its frame anchors, the editor's cycle
// wording refuses a closing placement, and injected cycles/depth chains fail
// by name instead of hanging.

import { describe, it, expect, afterEach } from 'vitest'
import type { AssemblyDoc, PartDoc, PartResult, Transform3D } from '@/types/cad'
import type { BoundDoc } from '../boundDoc'
import { partFrameAnchorId, toPartBundle, type Anchor, type PartBundle } from '@/kernel/partBundle'
import { makeEchoSolver, makeTranslateSolver, makeWireStatusSolver } from '@/kernel/solveAssemblyTestUtils'
import { createHeadlessAssembly, emptyDriveAssemblyDoc, setMateSolver, type AssemblyScriptStep, type InjectedBundle } from '../headlessAssembly'
import { exportAssemblyHeadless, measureAssemblyFlatHeadless, measureAssemblyHeadless, runAssemblyHeadless } from '../headlessOps'
import { findMate } from '@/utils/assemblyMutations'

const IDENTITY: Transform3D = { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }
const at = (tx: number, ty = 0, tz = 0): Transform3D => ({ ...IDENTITY, tx, ty, tz })

function partDoc(id: string): PartDoc {
  return { version: 1, kind: 'part', features: [{ id, kind: 'sketch' }] } as PartDoc
}

function instance(handle: string, docId: string, transform: Transform3D = IDENTITY, fixed = false) {
  return {
    id: `inst_${handle}`,
    kind: 'part_instance' as const,
    instance: { handle, doc_id: docId, doc_rev: 0, transform, ...(fixed && { fixed: true }) },
  }
}

function assemblyDoc(instances: ReturnType<typeof instance>[], mates: AssemblyDoc['features'] = []): AssemblyDoc {
  const doc = emptyDriveAssemblyDoc()
  doc.features = [...(doc.features ?? []), ...instances, ...(mates ?? [])]
  return doc
}

function faceMate(id: string, refA: { part: string; anchor: string }, refB: { part: string; anchor: string }) {
  return {
    id,
    kind: 'mate' as const,
    mate: { kind: 'fixed' as const, ref_a: refA, ref_b: refB },
  }
}

const FACE_ANCHOR: Anchor = {
  kind: 'plane', point: [0, 0, 0], axis: [0, 0, 1], geom_hash: '@u|face', created_by: 'ex1',
}

const PART_RESULT: PartResult = {
  id: 'body_ex1',
  created_by: 'ex1',
  modified_by: [],
  edges: [],
  mesh: {
    vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
    faces: [[0, 1, 2]],
    face_data: [{ centroid: [0, 0, 0], normal: [0, 0, 1], surface_type: 'flatface' }],
    face_queries: ['q_face'],
    face_edge_queries: [[]],
  },
}

function bundleOf(docId: string): InjectedBundle {
  const base = toPartBundle(docId, 'h', {})
  const bundle: PartBundle = {
    ...base,
    bodies: [{
      partId: 'body_ex1',
      mesh: {
        vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2]),
        faceIdsPerTriangle: new Uint32Array([0]),
      },
      edges: [],
      entityAnchors: { faces: [['face']], edges: [], vertices: [] },
    }],
    anchors: { ...base.anchors, face: FACE_ANCHOR },
    partAnchors: { body_ex1: ['face'] },
  }
  return { bundle, bodies: { body_ex1: PART_RESULT } }
}

const bundleSource = async (docId: string): Promise<InjectedBundle> => bundleOf(docId)

afterEach(() => {
  setMateSolver(null)
})

describe('headless sub-assemblies', () => {
  it('solves a two-level assembly, moving the sub-assembly rigidly with a parent mate', async () => {
    setMateSolver(makeTranslateSolver(25))
    const child = assemblyDoc([instance('leaf', 'leaf_part', at(10))])
    const parent = assemblyDoc(
      [instance('anchor', 'anchor_part', IDENTITY, true), instance('sub', 'sub', at(100))],
      [faceMate('m1', { part: 'anchor', anchor: 'face' }, { part: 'sub', anchor: partFrameAnchorId('Origin')! })],
    )
    const binding = new Map<string, BoundDoc>([
      ['sub', child],
      ['leaf_part', partDoc('leaf_part')],
      ['anchor_part', partDoc('anchor_part')],
    ])
    const result = await runAssemblyHeadless({ doc: parent, parts: binding, steps: [], bundleSource })
    expect(result.ok).toBe(true)
    expect(result.mates).toEqual([])
    const sub = result.instances.find(row => row.handle === 'sub')!
    expect(sub.kind).toBe('assembly')
    // The fixed mate seeds the sub-assembly at the anchor plus the solver's
    // 25 mm shift; its leaf moves by the same delta, rigidly.
    expect(sub.position[0]).toBeCloseTo(25, 6)
    expect(sub.leaves).toEqual([
      expect.objectContaining({
        path: 'sub/leaf',
        doc_id: 'leaf_part',
        pose: expect.objectContaining({ position: expect.arrayContaining([35]) }),
      }),
    ])
  })

  it('add_part of a bound assembly and a fixed mate to its frame anchor solves', async () => {
    setMateSolver(makeEchoSolver())
    const child = assemblyDoc([instance('leaf', 'leaf_part')])
    const binding = new Map<string, BoundDoc>([
      ['sub', child],
      ['leaf_part', partDoc('leaf_part')],
    ])
    const steps: AssemblyScriptStep[] = [
      { mutation: { type: 'add_part', handle: 'sub', part: 'sub', position: [40, 0, 0] } },
      { mutation: {
        type: 'add_mate', featureId: 'm_origin', kind: 'fixed',
        ref_a: { part: '__assembly', anchor: 'AssemblyOrigin' },
        ref_b: { part: 'sub', anchor: 'Origin' },
      } },
    ]
    const result = await runAssemblyHeadless({ doc: emptyDriveAssemblyDoc(), parts: binding, steps })
    expect(result.ok).toBe(true)
    expect(result.mates).toEqual([])
    expect(findMate(result.doc, 'm_origin')!.ref_b.anchor).toBe(partFrameAnchorId('Origin'))
    const sub = result.instances.find(row => row.handle === 'sub')!
    expect(sub.kind).toBe('assembly')
    expect(sub.leaves?.map(leaf => leaf.path)).toEqual(['sub/leaf'])
  })

  it('refuses an add_part that would close a cycle with the editor wording', async () => {
    setMateSolver(makeEchoSolver())
    const loop = assemblyDoc([instance('back', '__host')])
    const session = createHeadlessAssembly({
      doc: emptyDriveAssemblyDoc(),
      parts: new Map<string, BoundDoc>([['loop', loop]]),
      bundleSource,
    })
    try {
      const outcome = await session.run([
        { mutation: { type: 'add_part', handle: 'loopInst', part: 'loop' } },
      ])
      expect(outcome.ok).toBe(false)
      expect(outcome.steps[0].error?.message).toContain('would make a circular assembly')
      expect(outcome.steps[0].error?.message).toContain('loop > this assembly')
    } finally {
      session.dispose()
    }
  })

  it('fails an injected cyclic binding on its instance by name and does not hang', async () => {
    setMateSolver(makeEchoSolver())
    const loop = assemblyDoc([instance('self', 'a')])
    const host = assemblyDoc([instance('sub', 'a')])
    const session = createHeadlessAssembly({
      doc: host,
      parts: new Map<string, BoundDoc>([['a', loop]]),
      bundleSource,
    })
    try {
      const response = await session.solve()
      expect(response.status.parts.sub).toMatchObject({ failed: true })
      expect(response.status.parts.sub.error).toContain('circular assembly reference')
      const outcome = await session.run([])
      expect(outcome.ok).toBe(true)
      const row = (await runAssemblyHeadless({
        doc: host,
        parts: new Map<string, BoundDoc>([['a', loop]]),
        steps: [],
        bundleSource,
      })).parts.find(problem => problem.docId === 'a')
      expect(row?.error).toContain('circular assembly reference')
    } finally {
      session.dispose()
    }
  })

  it('fails a depth-33 chain at the cap by name', async () => {
    setMateSolver(makeEchoSolver())
    const chain = new Map<string, PartDoc | AssemblyDoc>()
    chain.set('leaf_part', partDoc('leaf_part'))
    for (let level = 33; level >= 1; level--) {
      const next = level === 33 ? 'leaf_part' : `a${level + 1}`
      chain.set(`a${level}`, assemblyDoc([instance('next', next)]))
    }
    const host = assemblyDoc([instance('root', 'a1')])
    const result = await runAssemblyHeadless({
      doc: host,
      parts: chain,
      steps: [],
      bundleSource,
    })
    expect(result.ok).toBe(true)
    const row = result.parts.find(problem => problem.docId === 'a1')
    expect(row?.error).toContain('exceeds 32 levels')
    expect(row?.error).toContain('a33')
  })

  it('lets an overconstrained child enter at its last poses with a warning on the parent row', async () => {
    setMateSolver(makeWireStatusSolver(2))
    const child = assemblyDoc(
      [instance('leaf', 'leaf_part', at(10)), instance('leaf2', 'leaf_part2')],
      [faceMate('m_child', { part: 'leaf', anchor: 'face' }, { part: 'leaf2', anchor: 'face' })],
    )
    const parent = assemblyDoc([instance('sub', 'sub', at(100))])
    const binding = new Map<string, BoundDoc>([
      ['sub', child],
      ['leaf_part', partDoc('leaf_part')],
      ['leaf_part2', partDoc('leaf_part2')],
    ])
    const result = await runAssemblyHeadless({ doc: parent, parts: binding, steps: [], bundleSource })
    expect(result.ok).toBe(true)
    const row = result.parts.find(problem => problem.docId === 'sub')
    expect(row?.warning).toContain('overconstrained')
    const sub = result.instances.find(instanceRow => instanceRow.handle === 'sub')!
    expect(sub.kind).toBe('assembly')
    expect(sub.leaves?.[0].pose.position[0]).toBeCloseTo(110, 6)
  })

  it('resolves a mate ref leaf query to the prefixed anchor and refuses one without leaf', async () => {
    setMateSolver(makeEchoSolver())
    const child = assemblyDoc([instance('plate', 'leaf_part')])
    const binding = new Map<string, BoundDoc>([
      ['sub', child],
      ['leaf_part', partDoc('leaf_part')],
      ['anchor_part', partDoc('anchor_part')],
    ])
    const baseSteps: AssemblyScriptStep[] = [
      { mutation: { type: 'add_part', handle: 'anchor', part: 'anchor_part', fixed: true } },
      { mutation: { type: 'add_part', handle: 'sub', part: 'sub' } },
    ]
    const withLeaf = await runAssemblyHeadless({
      doc: emptyDriveAssemblyDoc(),
      parts: binding,
      bundleSource,
      steps: [
        ...baseSteps,
        { mutation: {
          type: 'add_mate', featureId: 'm1', kind: 'fixed',
          ref_a: { part: 'anchor', anchor: 'face' },
          ref_b: { part: 'sub', leaf: 'plate', query: 'q_face' },
        } },
      ],
    })
    expect(withLeaf.ok).toBe(true)
    const stored = findMate(withLeaf.doc, 'm1')!.ref_b
    expect(stored.anchor).toBe('plate/face')
    expect(stored.anchor_descriptor).toMatchObject({ geom_hash: '@u|face' })

    const withoutLeaf = await runAssemblyHeadless({
      doc: emptyDriveAssemblyDoc(),
      parts: binding,
      bundleSource,
      steps: [
        ...baseSteps,
        { mutation: {
          type: 'add_mate', featureId: 'm1', kind: 'fixed',
          ref_a: { part: 'anchor', anchor: 'face' },
          ref_b: { part: 'sub', query: 'q_face' },
        } },
      ],
    })
    expect(withoutLeaf.ok).toBe(false)
    const error = withoutLeaf.outcome.steps[2].error!
    expect(error.code).toBe('unresolved-ref')
    expect(error.message).toContain('leaves: plate')
  })

  it('reports an unresolved sub-assembly in measure and export instead of throwing', async () => {
    setMateSolver(makeEchoSolver())
    const loop = assemblyDoc([instance('self', 'loop')])
    const host = assemblyDoc([instance('sub', 'loop')])
    const binding = new Map<string, BoundDoc>([['loop', loop]])
    const measured = await measureAssemblyHeadless(host, binding)
    expect(measured).not.toBeNull()
    expect(measured!.state.parts.find(problem => problem.docId === 'loop')?.error).toContain('circular assembly reference')
    const exported = await exportAssemblyHeadless(host, binding, { format: 'step', bodyId: null })
    expect(exported).not.toBeNull()
    expect(exported!.bytes).toBeNull()
    expect(exported!.parts.find(problem => problem.docId === 'loop')?.error).toContain('circular assembly reference')
  })

  it('refuses flat on a sub-assembly instance by name', async () => {
    setMateSolver(makeEchoSolver())
    const child = assemblyDoc([instance('leaf', 'leaf_part')])
    await expect(measureAssemblyFlatHeadless(
      assemblyDoc([instance('sub', 'sub')]),
      new Map<string, BoundDoc>([['sub', child], ['leaf_part', partDoc('leaf_part')]]),
      { instance: 'sub' },
    )).rejects.toThrow('flat applies to a part instance; name a part instance')
  })
})
