// @vitest-environment node
//
// Part references in the headless assembly session: add_part, set_part_doc and
// add_part_pattern fill or refuse part ids by name, pattern selectors scope to
// the selected part, and the reply reports a stale part per instance even when
// the document build itself is clean.

import { describe, it, expect, afterEach } from 'vitest'
import type { AssemblyDoc, PartDoc, PartResult } from '@/types/cad'
import { MISSING_PART_ERROR, type PartBundle } from '@/kernel/partBundle'
import { BUNDLE_SCHEMA } from '@/kernel/partBundle'
import { NO_PARTS_TO_PLACE, PART_WITHOUT_ID, importStepPartIds } from '@/utils/partRefs'
import { makeEchoSolver } from '@/kernel/solveAssemblyTestUtils'
import { emptyDriveAssemblyDoc, setMateSolver, type InjectedBundle } from '../headlessAssembly'
import { runAssemblyHeadless } from '../headlessOps'
import type { AssemblyScriptStep } from '../headlessAssembly'
import { findInstance, partInstances } from '@/utils/assemblyMutations'

function partDoc(id: string): PartDoc {
  return { version: 1, kind: 'part', features: [{ id, kind: 'sketch' }] } as PartDoc
}

function assemblyDoc(instances: Array<{ handle: string; doc_id: string; part_id?: string }>): AssemblyDoc {
  const doc = emptyDriveAssemblyDoc()
  doc.features = [
    ...(doc.features ?? []),
    ...instances.map(row => ({
      id: `inst_${row.handle}`,
      kind: 'part_instance' as const,
      instance: {
        handle: row.handle,
        doc_id: row.doc_id,
        ...(row.part_id !== undefined && { part_id: row.part_id }),
        doc_rev: 0,
        transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 },
      },
    })),
  ]
  return doc
}

// A bundle with one empty body per part id, no anchors unless asked for.
function partsBundle(
  docId: string,
  partIds: string[],
  extra: Partial<PartBundle> = {},
  partResults?: Record<string, PartResult>,
): InjectedBundle {
  const mesh = (partId?: string) => ({
    ...(partId !== undefined && { partId }),
    mesh: { vertices: new Float32Array(0), indices: new Uint32Array(0), faceIdsPerTriangle: new Uint32Array(0) },
    edges: [],
    entityAnchors: { faces: [], edges: [], vertices: [] },
  })
  const bundle: PartBundle = {
    doc_id: docId,
    content_hash: docId,
    schema: BUNDLE_SCHEMA,
    bodies: partIds.length > 0 ? partIds.map(mesh) : [mesh()],
    anchors: {},
    partAnchors: Object.fromEntries(partIds.map(id => [id, []])),
    frameAnchors: [],
    ...extra,
  }
  if (partIds.length === 0) {
    bundle.bodies = []
    bundle.partAnchors = {}
  }
  const results = partResults ?? Object.fromEntries(partIds.map(id => [
    id, { id, created_by: 'ex1', modified_by: [] } as PartResult,
  ]))
  return { bundle, bodies: results }
}

// A multi-body wall/nut pair for the pattern cases: each part has its own flat
// faces, so a selector run against the wrong part matches a different count.
function patternBundle(docId: string): InjectedBundle {
  const face = (offset: number) => ({
    centroid: [offset, 0, 0] as [number, number, number],
    normal: [0, 1, 0] as [number, number, number],
    surface_type: 'flatface' as const,
  })
  const part = (id: string, points: number[]): PartResult => ({
    id, created_by: 'ex1', modified_by: [],
    mesh: {
      vertices: [], faces: [],
      face_data: points.map(face),
      face_queries: points.map((x) => `q_${id}_${x}`),
      face_edge_queries: points.map(() => []),
    },
  })
  const anchors = {
    a0: { kind: 'plane' as const, point: [0, 0, 0] as [number, number, number], axis: [0, 1, 0] as [number, number, number], geom_hash: '@u|a0', created_by: 'ex1' },
    a1: { kind: 'plane' as const, point: [20, 0, 0] as [number, number, number], axis: [0, 1, 0] as [number, number, number], geom_hash: '@u|a1', created_by: 'ex1' },
    b0: { kind: 'plane' as const, point: [5, 0, 0] as [number, number, number], axis: [0, 1, 0] as [number, number, number], geom_hash: '@u|b0', created_by: 'ex1' },
  }
  const bundle: PartBundle = {
    doc_id: docId,
    content_hash: docId,
    schema: BUNDLE_SCHEMA,
    bodies: [{
      partId: 'body_a',
      mesh: { vertices: new Float32Array(0), indices: new Uint32Array(0), faceIdsPerTriangle: new Uint32Array(0) },
      edges: [],
      entityAnchors: { faces: [['a0'], ['a1']], edges: [], vertices: [] },
    }, {
      partId: 'body_b',
      mesh: { vertices: new Float32Array(0), indices: new Uint32Array(0), faceIdsPerTriangle: new Uint32Array(0) },
      edges: [],
      entityAnchors: { faces: [['b0']], edges: [], vertices: [] },
    }],
    anchors,
    partAnchors: { body_a: ['a0', 'a1'], body_b: ['b0'] },
    frameAnchors: [],
  }
  return { bundle, bodies: { body_a: part('body_a', [0, 20]), body_b: part('body_b', [5]) } }
}

afterEach(() => {
  setMateSolver(null)
})

describe('headless add_part / set_part_doc part references', () => {
  it('fills a single part id on add_part and stores the explicit multi-part id', async () => {
    setMateSolver(makeEchoSolver())
    const parts = new Map<string, PartDoc>([
      ['single', partDoc('single')],
      ['multi', partDoc('multi')],
    ])
    const bundleSource = async (docId: string): Promise<InjectedBundle> => (
      docId === 'single'
        ? partsBundle(docId, ['body_a'])
        : partsBundle(docId, ['body_a', 'body_b'])
    )

    const single = await runAssemblyHeadless({
      doc: emptyDriveAssemblyDoc(),
      parts,
      bundleSource,
      steps: [
        { mutation: { type: 'add_part', handle: 'one', part: 'single', fixed: true } },
        { mutation: { type: 'add_part', handle: 'two', part: 'multi', partId: 'body_b' } },
      ],
    })
    expect(single.ok).toBe(true)
    expect(findInstance(single.doc, 'one')!.part_id).toBe('body_a')
    expect(findInstance(single.doc, 'two')!.part_id).toBe('body_b')
    expect(single.instances.map(row => [row.handle, row.partId])).toEqual([
      ['one', 'body_a'],
      ['two', 'body_b'],
    ])

    const omitted = await runAssemblyHeadless({
      doc: emptyDriveAssemblyDoc(),
      parts,
      bundleSource,
      steps: [{ mutation: { type: 'add_part', handle: 'two', part: 'multi' } }],
    })
    expect(omitted.ok).toBe(false)
    expect(omitted.outcome.steps[0].error?.code).toBe('invalid-mutation')
    expect(omitted.outcome.steps[0].error?.message).toContain('body_a')
    expect(omitted.outcome.steps[0].error?.message).toContain('body_b')
    expect(partInstances(omitted.doc)).toEqual([])
  })

  it('refuses zero-part, stale-part, missing-id and assembly-target placements by name', async () => {
    setMateSolver(makeEchoSolver())
    const sub = assemblyDoc([])
    const parts = new Map<string, PartDoc | AssemblyDoc>([
      ['zero', partDoc('zero')],
      ['multi', partDoc('multi')],
      ['missing_id', partDoc('missing_id')],
      ['sub', sub],
    ])
    const bundleSource = async (docId: string): Promise<InjectedBundle> => {
      if (docId === 'zero') return partsBundle(docId, [])
      if (docId === 'missing_id') {
        return {
          bundle: {
            doc_id: docId, content_hash: docId, schema: BUNDLE_SCHEMA,
            bodies: [{
              mesh: { vertices: new Float32Array(0), indices: new Uint32Array(0), faceIdsPerTriangle: new Uint32Array(0) },
              edges: [],
              entityAnchors: { faces: [], edges: [], vertices: [] },
            }],
            anchors: {},
            partAnchors: {},
            frameAnchors: [],
          },
          bodies: {},
        }
      }
      return partsBundle(docId, ['body_a', 'body_b'])
    }
    type MutationStep = Extract<AssemblyScriptStep, { mutation: unknown }>
    const runStep = async (mutation: MutationStep['mutation']) => runAssemblyHeadless({
      doc: emptyDriveAssemblyDoc(),
      parts: parts as Map<string, PartDoc>,
      bundleSource,
      steps: [{ mutation } as MutationStep],
    })

    const zero = await runStep({ type: 'add_part', handle: 'a', part: 'zero' })
    expect(zero.outcome.steps[0].error?.message).toContain(NO_PARTS_TO_PLACE)

    const stale = await runStep({ type: 'add_part', handle: 'a', part: 'multi', partId: 'gone' })
    expect(stale.outcome.steps[0].error?.message).toContain(MISSING_PART_ERROR)

    const missingId = await runStep({ type: 'add_part', handle: 'a', part: 'missing_id' })
    expect(missingId.outcome.steps[0].error?.message).toContain(PART_WITHOUT_ID)

    const assembly = await runStep({ type: 'add_part', handle: 'a', part: 'sub', partId: 'body_a' })
    expect(assembly.outcome.steps[0].error?.message).toContain('assembly instance cannot carry a part id')
  })

  it('set_part_doc fills, refuses, and clears a part reference on an assembly target', async () => {
    setMateSolver(makeEchoSolver())
    const parts = new Map<string, PartDoc | AssemblyDoc>([
      ['single', partDoc('single')],
      ['multi', partDoc('multi')],
      ['sub', assemblyDoc([])],
    ])
    const bundleSource = async (docId: string): Promise<InjectedBundle> => (
      docId === 'single'
        ? partsBundle(docId, ['body_a'])
        : partsBundle(docId, ['body_a', 'body_b'])
    )
    const start = assemblyDoc([{ handle: 'p1', doc_id: 'single', part_id: 'body_a' }])

    const filled = await runAssemblyHeadless({
      doc: start,
      parts: parts as Map<string, PartDoc>,
      bundleSource,
      steps: [{ mutation: { type: 'set_part_doc', handle: 'p1', part: 'single' } }],
    })
    expect(filled.ok).toBe(true)
    expect(findInstance(filled.doc, 'p1')!.part_id).toBe('body_a')

    const cleared = await runAssemblyHeadless({
      doc: start,
      parts: parts as Map<string, PartDoc>,
      bundleSource,
      steps: [{ mutation: { type: 'set_part_doc', handle: 'p1', part: 'sub' } }],
    })
    expect(cleared.ok).toBe(true)
    expect(findInstance(cleared.doc, 'p1')!.doc_id).toBe('sub')
    expect(findInstance(cleared.doc, 'p1')!.part_id).toBeUndefined()

    const omitted = await runAssemblyHeadless({
      doc: start,
      parts: parts as Map<string, PartDoc>,
      bundleSource,
      steps: [{ mutation: { type: 'set_part_doc', handle: 'p1', part: 'multi' } }],
    })
    expect(omitted.outcome.steps[0].error?.message).toContain('body_a')
    expect(omitted.outcome.steps[0].error?.message).toContain('body_b')

    const assemblyWithId = await runAssemblyHeadless({
      doc: start,
      parts: parts as Map<string, PartDoc>,
      bundleSource,
      steps: [{ mutation: { type: 'set_part_doc', handle: 'p1', part: 'sub', partId: 'body_a' } }],
    })
    expect(assemblyWithId.outcome.steps[0].error?.message).toContain('assembly instance cannot carry a part id')
  })

  it('scopes pattern selectors and copies to the target part', async () => {
    setMateSolver(makeEchoSolver())
    const parts = new Map<string, PartDoc>([['pattern_multi', partDoc('pattern_multi')]])
    const bundleSource = async (docId: string): Promise<InjectedBundle> => patternBundle(docId)
    const start = assemblyDoc([{ handle: 'holder', doc_id: 'pattern_multi', part_id: 'body_a' }])
    const pattern = {
      type: 'add_part_pattern' as const,
      handlePrefix: 'nut',
      part: 'pattern_multi',
      partId: 'body_b',
      kind: 'fixed' as const,
      ref_a: { part: 'holder', selector: { kind: 'face', where: { type: 'flatface' } } },
      ref_b: { selector: { kind: 'face', where: { type: 'flatface' } } },
    }
    const scoped = await runAssemblyHeadless({
      doc: start,
      parts: parts as Map<string, PartDoc>,
      bundleSource,
      steps: [{ mutation: pattern }],
    })
    expect(scoped.ok).toBe(true)
    const copies = partInstances(scoped.doc).filter(inst => inst.handle.startsWith('nut'))
    expect(copies.map(inst => inst.part_id)).toEqual(['body_b', 'body_b'])

    // Without partId a multi-part pattern target is refused, listing its ids.
    const refused = await runAssemblyHeadless({
      doc: start,
      parts: parts as Map<string, PartDoc>,
      bundleSource,
      steps: [{ mutation: { ...pattern, partId: undefined } as never }],
    })
    expect(refused.outcome.steps[0].error?.message).toContain('body_a')
    expect(refused.outcome.steps[0].error?.message).toContain('body_b')
  })

  it('reports a stale part per instance without collapsing the healthy sibling', async () => {
    setMateSolver(makeEchoSolver())
    const parts = new Map<string, PartDoc>([['multi', partDoc('multi')]])
    const start = assemblyDoc([
      { handle: 'good', doc_id: 'multi', part_id: 'body_a' },
      { handle: 'bad', doc_id: 'multi', part_id: 'gone' },
    ])
    const result = await runAssemblyHeadless({
      doc: start,
      parts,
      bundleSource: async docId => partsBundle(docId, ['body_a', 'body_b']),
      steps: [],
    })
    expect(result.ok).toBe(true)
    const failed = result.parts.find(problem => problem.handle === 'bad')
    expect(failed).toMatchObject({ handle: 'bad', docId: 'multi', partId: 'gone' })
    expect(failed?.error).toContain(MISSING_PART_ERROR)
    expect(result.parts.some(problem => problem.handle === 'good')).toBe(false)
  })
})

// Importing the STEP naming helper here keeps the bundle fixtures above tied to
// the same body-id convention a synthesized import uses.
void importStepPartIds
