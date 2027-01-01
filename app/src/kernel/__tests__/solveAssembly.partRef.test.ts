import { describe, it, expect, beforeEach } from 'vitest'
import 'fake-indexeddb/auto'
import { solveAssembly } from '../solveAssembly'
import { bundleCachePut } from '../bundleCache'
import {
  anchorIdFor, BUNDLE_SCHEMA, MISSING_PART_ERROR, PART_FRAME_ANCHORS, partFrameAnchorId,
  type Anchor, type PartBundle, type PartMesh,
} from '../partBundle'
import {
  freshDb, identityTransform, makeBundle, makeEchoSolver, makeEmptyBundle, makeRelay,
} from '../solveAssemblyTestUtils'
import type { AssemblyBundle } from '../assemblyBundle'

beforeEach(() => { freshDb() })

function frameBundle(doc_id: string, content_hash: string): PartBundle {
  const anchors: Record<string, Anchor> = {}
  const frameAnchors: string[] = []
  for (const anchor of Object.values(PART_FRAME_ANCHORS)) {
    const id = partFrameAnchorId(Object.keys(PART_FRAME_ANCHORS).find(k => PART_FRAME_ANCHORS[k as keyof typeof PART_FRAME_ANCHORS] === anchor)!)!
    frameAnchors.push(id)
    anchors[id] = { ...anchor, point: [...anchor.point], axis: [...anchor.axis] }
  }
  const makePart = (partId: string, faceId: string, x: number): { mesh: PartMesh; anchor: Anchor } => {
    const anchor: Anchor = {
      kind: 'plane', point: [x, 0, 0], axis: [0, 0, 1], geom_hash: `@u|${faceId}`, created_by: 'ex1',
    }
    return {
      mesh: {
        partId,
        mesh: {
          vertices: new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0]),
          indices: new Uint32Array([0, 1, 2]),
          faceIdsPerTriangle: new Uint32Array([0]),
        },
        edges: [],
        entityAnchors: { faces: [[anchorIdFor(anchor.geom_hash, 'plane')]], edges: [], vertices: [] },
      },
      anchor,
    }
  }
  const a = makePart('body_a', 'a', 0)
  const b = makePart('body_b', 'b', 10)
  const partAnchors: Record<string, string[]> = { body_a: [], body_b: [] }
  for (const [partId, made] of [['body_a', a], ['body_b', b]] as const) {
    const id = anchorIdFor(made.anchor.geom_hash, 'plane')
    anchors[id] = made.anchor
    partAnchors[partId]!.push(id)
  }
  return {
    doc_id, content_hash, schema: BUNDLE_SCHEMA,
    bodies: [a.mesh, b.mesh], anchors, partAnchors, frameAnchors,
  }
}

describe('solveAssembly part references', () => {
  it('selects only the explicit part mesh, anchors and entity anchors plus the frame', async () => {
    const { relay, partDocs } = makeRelay()
    partDocs.set('doc', { kind: 'part', features: [] })
    await bundleCachePut(frameBundle('doc', '1'))

    const parts = [
      { handle: 'p1', doc_id: 'doc', part_id: 'body_a', transform: identityTransform() },
    ]
    const result = await solveAssembly(parts, { doc: '1' }, [], relay, makeEchoSolver())

    expect(result.status.parts['p1']?.failed ?? false).toBe(false)
    expect(result.bodies['p1']).toHaveLength(1)
    expect(result.bodies['p1'][0].partId).toBe('body_a')
    expect(result.bodies['p1'][0].entityAnchors?.faces).toHaveLength(1)
    expect(result.leaves?.['p1']).toEqual([
      expect.objectContaining({ doc_id: 'doc', part_id: 'body_a', visible: true }),
    ])
    const anchorIds = Object.keys(result.localAnchors['p1'])
    expect(anchorIds).toContain(anchorIdFor('@u|a', 'plane'))
    expect(anchorIds).not.toContain(anchorIdFor('@u|b', 'plane'))
    expect(anchorIds).toContain(partFrameAnchorId('Origin')!)
  })

  it('builds one document once for two scoped instances and fails only the stale handle', async () => {
    const { relay, partDocs } = makeRelay()
    partDocs.set('doc', { kind: 'part', features: [] })
    relay.requestBuildBundle = async (doc_id: string, content_hash: string) => frameBundle(doc_id, content_hash)
    // The second request must not rebuild.
    const originalBuild = relay.requestBuildBundle
    let builds = 0
    relay.requestBuildBundle = async (doc_id, content_hash, spec) => {
      builds++
      return originalBuild(doc_id, content_hash, spec)
    }

    const parts = [
      { handle: 'p1', doc_id: 'doc', part_id: 'body_a', transform: identityTransform() },
      { handle: 'p2', doc_id: 'doc', part_id: 'body_b', transform: identityTransform() },
      { handle: 'bad', doc_id: 'doc', part_id: 'gone', transform: identityTransform() },
    ]
    const result = await solveAssembly(parts, { doc: '1' }, [], relay, makeEchoSolver())

    expect(builds).toBe(1)
    expect(result.bodies['p1'][0].partId).toBe('body_a')
    expect(result.bodies['p2'][0].partId).toBe('body_b')
    expect(result.bodies['bad']).toEqual([])
    expect(result.status.parts['bad']?.failed).toBe(true)
    expect(result.status.parts['bad']?.error).toBe(MISSING_PART_ERROR)
    expect(result.status.parts['p1']?.failed ?? false).toBe(false)
    expect(result.leaves?.['bad']).toEqual([])
  })

  it('shares one build through the in-solve memo when the content hash is absent', async () => {
    const { relay, partDocs } = makeRelay()
    partDocs.set('doc', { kind: 'part', features: [] })
    const originalBuild = relay.requestBuildBundle
    let builds = 0
    relay.requestBuildBundle = async (doc_id, content_hash) => {
      builds++
      return frameBundle(doc_id, content_hash)
    }
    const result = await solveAssembly([
      { handle: 'p1', doc_id: 'doc', part_id: 'body_a', transform: identityTransform() },
      { handle: 'p2', doc_id: 'doc', part_id: 'body_b', transform: identityTransform() },
    ], {}, [], relay, makeEchoSolver())
    expect(builds).toBe(1)
    expect(result.bodies['p1'][0].partId).toBe('body_a')
    expect(result.bodies['p2'][0].partId).toBe('body_b')
    void originalBuild
  })

  it('refuses a legacy whole-document binding over a multi-part document', async () => {
    const { relay, partDocs } = makeRelay()
    partDocs.set('doc', { kind: 'part', features: [] })
    await bundleCachePut(frameBundle('doc', '1'))

    const result = await solveAssembly(
      [{ handle: 'p1', doc_id: 'doc', transform: identityTransform() }],
      { doc: '1' }, [], relay, makeEchoSolver(),
    )
    expect(result.bodies['p1']).toEqual([])
    expect(result.status.parts['p1']?.failed).toBe(true)
    expect(result.status.parts['p1']?.error).toContain('has 2 parts; replace this instance with one part')
  })

  it('keeps the legacy single-part and empty behaviours', async () => {
    const { relay, partDocs } = makeRelay()
    partDocs.set('one', { kind: 'part', features: [] })
    partDocs.set('empty', { kind: 'part', features: [] })
    await bundleCachePut(makeEmptyBundle('empty', '1'))
    await bundleCachePut(makeBundle('one', '1'))

    const single = await solveAssembly(
      [{ handle: 'p1', doc_id: 'one', transform: identityTransform() }],
      { one: '1' }, [], relay, makeEchoSolver(),
    )
    expect(single.bodies['p1']).toHaveLength(1)
    expect(single.bodies['p1'][0].partId).toBe('body_1')

    const empty = await solveAssembly(
      [{ handle: 'e', doc_id: 'empty', transform: identityTransform() }],
      { empty: '1' }, [], relay, makeEchoSolver(),
    )
    expect(empty.bodies['e']).toEqual([])
    expect(empty.status.parts['e']?.empty).toBe(true)
    expect(Object.keys(empty.localAnchors['e']).length).toBeGreaterThan(0)
  })

  it('refuses a part id on an assembly composite bundle', async () => {
    const composite: AssemblyBundle = {
      doc_id: '', content_hash: '1', schema: BUNDLE_SCHEMA, bodies: [], anchors: {},
      leaves: [],
    }
    const { relay } = makeRelay()
    const result = await solveAssembly(
      [{ handle: 'sub', doc_id: 'subdoc', part_id: 'body_a', transform: identityTransform(), bundle: composite }],
      {}, [], relay, makeEchoSolver(),
    )
    expect(result.status.parts['sub']?.failed).toBe(true)
    expect(result.status.parts['sub']?.error).toContain('assembly instance cannot carry a part id')
  })
})
