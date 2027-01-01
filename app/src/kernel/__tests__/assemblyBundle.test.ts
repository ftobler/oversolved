import { describe, it, expect } from 'vitest'
import type { PartInstance, PartLook, Transform3D } from '@/types/cad'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import { buildAssemblyBundle, subassemblyEmptyWarning, subassemblyWarning, type SubassemblySolvePayload } from '@/kernel/assemblyBundle'
import { solveAssembly, type MeshPayload } from '@/kernel/solveAssembly'
import { makeEchoSolver, makeRelay } from '@/kernel/solveAssemblyTestUtils'
import { partFrameAnchorId } from '@/kernel/partBundle'
import { assemblyBundleKey, partBundleKey } from '@/workspace/contentHash'

function instance(handle: string, docId: string, extra: Partial<PartInstance> = {}): PartInstance {
  return { handle, doc_id: docId, doc_rev: 1, transform: { ...IDENTITY_TRANSFORM }, ...extra }
}

function mesh(tx: number): MeshPayload {
  return {
    vertices: new Float32Array([tx, 0, 0]),
    indices: new Uint32Array([0]),
    faceIdsPerTriangle: new Uint32Array([0]),
    edges: [],
    entityAnchors: {
      faces: [['a_face']],
      edges: [],
      vertices: [],
    },
  }
}

function posed(tx: number): Transform3D {
  return { ...IDENTITY_TRANSFORM, tx }
}

function childPayload(): SubassemblySolvePayload {
  return {
    transforms: { left: posed(10), right: posed(20) },
    bodies: { left: [mesh(10)], right: [mesh(20)] },
    // Part-frame anchors at the origin: the flattening poses them at the child
    // transforms, so they land at x = 10 and x = 20 in the composite frame.
    localAnchors: {
      left: { a_left: { kind: 'plane', point: [0, 0, 0], axis: [0, 0, 1] } },
      right: { a_right: { kind: 'plane', point: [0, 0, 0], axis: [0, 0, 1] } },
    },
    anchorDescriptors: {
      left: { a_left: { geom_hash: '@u|left', kind: 'plane', created_by: 'box', point: [0, 0, 0] } },
      right: { a_right: { geom_hash: '@u|right', kind: 'plane', created_by: 'box', point: [0, 0, 0] } },
    },
    leaves: {
      left: [{ doc_id: 'p-left', transform: posed(10), visible: true }],
      right: [{ doc_id: 'p-right', transform: posed(20), visible: true }],
    },
    status: {
      verdict: 'fully_constrained', residualNorm: 0, rank: 0, dof: 0, iters: 1,
      mates: {}, parts: {},
    },
  }
}

describe('buildAssemblyBundle', () => {
  const instances = [instance('left', 'p-left'), instance('right', 'p-right')]

  it('prefixes every leaf anchor id with its child instance handle', () => {
    const bundle = buildAssemblyBundle('ch', instances, childPayload())
    expect(Object.keys(bundle.anchors).sort()).toContain('left/a_left')
    expect(Object.keys(bundle.anchors).sort()).toContain('right/a_right')
    expect(bundle.anchors['left/a_left'].point).toEqual([10, 0, 0])
    expect(bundle.anchors['right/a_right'].point).toEqual([20, 0, 0])
    // The durable identity rides through, so a parent ref can re-find it after a
    // cache wipe.
    expect(bundle.anchors['left/a_left'].geom_hash).toBe('@u|left')
  })

  it('keeps each leaf body\'s look through a sub-assembly inside a sub-assembly', async () => {
    const look: PartLook = {
      color: '#808080', transparency: 0.5, metalness: 1, roughness: 0.2, transmission: 0.6,
      finish: { kind: 'fdm', up: 'z' },
    }
    const payload = childPayload()
    payload.bodies.left = [{ ...mesh(10), look }]
    const inner = buildAssemblyBundle('inner', instances, payload)
    expect(inner.bodies[0].look).toEqual(look)
    expect(inner.bodies[1]).not.toHaveProperty('look')

    // The real solve sits between the two levels, so the look has to survive
    // both the solver's payload and the second flattening.
    const middle = await solveAssembly(
      [{ handle: 'sub', doc_id: 'a-sub', transform: { ...IDENTITY_TRANSFORM }, bundle: inner }],
      {}, [], makeRelay().relay, makeEchoSolver(),
    )
    expect(middle.bodies.sub[0].look).toEqual(look)
    const outer = buildAssemblyBundle('outer', [instance('sub', 'a-sub')], {
      transforms: middle.transforms, bodies: middle.bodies, localAnchors: {},
    })
    expect(outer.bodies[0].leafPath).toBe('sub/left')
    expect(outer.bodies[0].look).toEqual(look)
    expect(outer.bodies[1]).not.toHaveProperty('look')
  })

  it('emits a fallback leaf when a scoped child solve failed with no leaves', () => {
    const payload = childPayload()
    payload.bodies.left = []
    payload.leaves = { left: [], right: [{ doc_id: 'p-right', transform: posed(20), visible: true }] }
    const scoped = [
      instance('left', 'p-left', { part_id: 'body_left' }),
      instance('right', 'p-right'),
    ]
    const bundle = buildAssemblyBundle('ch', scoped, payload)
    expect(bundle.leaves[0]).toMatchObject({
      doc_id: 'p-left', part_id: 'body_left', path: 'left', visible: true,
    })
    expect(bundle.leaves[1]).toMatchObject({ doc_id: 'p-right', path: 'right' })
  })

  it('carries each leaf body\'s edge end-vertex indices into the composite', () => {
    const payload = childPayload()
    const edgeVertices: [number, number][] = [[1, 2]]
    payload.bodies.left = [{ ...mesh(10), edgeVertices }]
    const bundle = buildAssemblyBundle('ch', instances, payload)
    expect(bundle.bodies[0].edgeVertices).toEqual(edgeVertices)
    expect(bundle.bodies[1].edgeVertices).toBeUndefined()
  })

  it('carries each leaf body\'s face facts into the composite, unchanged in the child frame', () => {
    const payload = childPayload()
    const faces = [{
      surface_type: 'cylinderface',
      centroid: [10, 0, 0] as [number, number, number],
      normal: [1, 0, 0] as [number, number, number],
      frame: { origin: [10, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number], radius: 4 },
      area: 12,
    }]
    payload.bodies.left = [{ ...mesh(10), faces }]
    const bundle = buildAssemblyBundle('ch', instances, payload)
    expect(bundle.bodies[0].faces).toEqual(faces)
    expect(bundle.bodies[1].faces).toBeUndefined()
  })

  it('keeps a body-less child body in the composite array order', () => {
    const payload = childPayload()
    const empty = {
      vertices: new Float32Array(),
      indices: new Uint32Array(),
      faceIdsPerTriangle: new Uint32Array(),
      edges: [],
    }
    payload.bodies.left = [empty, mesh(10)]
    const bundle = buildAssemblyBundle('ch', instances, payload)
    expect(bundle.bodies.map(entry => [entry.leafPath, entry.leafBody])).toEqual([
      ['left', 0], ['left', 1], ['right', 0],
    ])
  })

  it('sets leafBody from the child body index when a direct part has no inner identity', () => {
    const payload = childPayload()
    payload.bodies.left = [mesh(10), mesh(11)]
    const bundle = buildAssemblyBundle('ch', instances, payload)
    expect(bundle.bodies.map(entry => entry.leafPath)).toEqual(['left', 'left', 'right'])
    expect(bundle.bodies.map(entry => entry.leafBody)).toEqual([0, 1, 0])
  })

  it('keeps the innermost leaf identity and face facts through a two-level nest', () => {
    const payload = childPayload()
    const faces = [{
      surface_type: 'flatface',
      centroid: [10, 0, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    }]
    payload.bodies.left = [{ ...mesh(10), leafPath: 'grand', leafBody: 2, faces }]
    const inner = buildAssemblyBundle('ch', instances, payload)
    expect(inner.bodies[0].leafPath).toBe('left/grand')
    expect(inner.bodies[0].leafBody).toBe(2)
    expect(inner.bodies[0].faces).toEqual(faces)

    const pages = inner.bodies.map(entry => ({
      vertices: entry.mesh.vertices,
      indices: entry.mesh.indices,
      faceIdsPerTriangle: entry.mesh.faceIdsPerTriangle,
      edges: entry.edges,
      leafPath: entry.leafPath,
      leafBody: entry.leafBody,
      faces: entry.faces,
    }))
    const outer = buildAssemblyBundle('outer', instances.slice(0, 1), {
      transforms: { left: posed(0), right: posed(0) },
      bodies: { left: pages },
      localAnchors: {},
      leaves: { left: inner.leaves },
    })
    expect(outer.bodies[0].leafPath).toBe('left/left/grand')
    expect(outer.bodies[0].leafBody).toBe(2)
    expect(outer.bodies[0].faces).toEqual(faces)
  })

  it('keeps a leaf body\'s thread faces untransformed: they are already in the composite frame', () => {
    const payload = childPayload()
    const threads = [{ face: 2, center: [10, 0, 4] as [number, number, number], axis: [0, 0, -1] as [number, number, number], length: 6, pitch: 1 }]
    payload.bodies.left = [{ ...mesh(10), threads }]
    const bundle = buildAssemblyBundle('ch', instances, payload)
    expect(bundle.bodies[0].threads).toEqual(threads)
    expect(bundle.bodies[1]).not.toHaveProperty('threads')
  })

  it('mints the sub-assembly frame anchors like a part', () => {
    const bundle = buildAssemblyBundle('ch', instances, childPayload())
    for (const name of ['Origin', 'Front', 'Top', 'Right']) {
      const id = partFrameAnchorId(name)
      expect(id).toBeDefined()
      expect(bundle.anchors[id!]).toBeDefined()
    }
  })

  it('flattens both children into bodies and prefixes their entity anchor ids', () => {
    const bundle = buildAssemblyBundle('ch', instances, childPayload())
    expect(bundle.bodies).toHaveLength(2)
    expect(bundle.bodies[0].entityAnchors?.faces[0]).toEqual(['left/a_face'])
    expect(bundle.bodies[1].entityAnchors?.faces[0]).toEqual(['right/a_face'])
  })

  it('keeps the flatten leaves in the sub-assembly frame for export', () => {
    const bundle = buildAssemblyBundle('ch', instances, childPayload())
    expect(bundle.leaves.map(leaf => leaf.doc_id).sort()).toEqual(['p-left', 'p-right'])
    expect(bundle.leaves.find(leaf => leaf.doc_id === 'p-left')?.transform.tx).toBe(10)
  })

  it('keeps a hidden child out of the drawn bodies but not out of the anchors', () => {
    const hidden = [instance('left', 'p-left', { visible: false }), instance('right', 'p-right')]
    const bundle = buildAssemblyBundle('ch', hidden, childPayload())
    expect(bundle.bodies).toHaveLength(1)
    expect(bundle.anchors['left/a_left']).toBeDefined()
    expect(bundle.leaves.find(leaf => leaf.doc_id === 'p-left')?.visible).toBe(false)
  })

  it('carries a failed child verdict as a warning instead of dropping the body', () => {
    const payload = childPayload()
    payload.status = {
      verdict: 'overconstrained', residualNorm: 1, rank: 0, dof: 0, iters: 1,
      error: 'residual above tolerance', mates: {}, parts: {},
    }
    const bundle = buildAssemblyBundle('ch', instances, payload)
    expect(bundle.bodies).toHaveLength(2)
    expect(bundle.warning).toContain('overconstrained')
  })

  it('reports no warning for a clean child solve', () => {
    expect(subassemblyWarning(childPayload().status)).toBeUndefined()
    expect(subassemblyWarning(undefined)).toBeUndefined()
  })

  it('warns on the parent when a child with geometry contains an empty part', () => {
    const payload = childPayload()
    payload.status!.parts = { left: { failed: false, empty: true, error: 'The part has no solid body.' } }
    const bundle = buildAssemblyBundle('ch', instances, payload)
    expect(bundle.bodies).toHaveLength(2)
    expect(bundle.warning).toBe('Contains a part with no solid body.')
    expect(subassemblyEmptyWarning(2, payload.status)).toBe('Contains a part with no solid body.')
  })

  it('counts more than one empty child in the warning', () => {
    const payload = childPayload()
    payload.status!.parts = {
      left: { failed: false, empty: true },
      right: { failed: false, empty: true },
    }
    expect(subassemblyEmptyWarning(2, payload.status)).toBe('Contains 2 parts with no solid body.')
  })

  it('leaves a fully empty composite to the parent solve, not to a warning', () => {
    const payload = childPayload()
    payload.bodies = {}
    payload.status!.parts = { left: { failed: false, empty: true } }
    const bundle = buildAssemblyBundle('ch', instances, payload)
    // Zero bodies is the parent solve's own empty-instance mark, so the row
    // must not also carry a "partly empty" warning.
    expect(bundle.bodies).toEqual([])
    expect(bundle.warning).toBeUndefined()
    expect(subassemblyEmptyWarning(0, payload.status)).toBeUndefined()
  })
})

describe('assemblyBundleKey', () => {
  it('is order independent over the child keys', () => {
    expect(assemblyBundleKey('asm', ['a', 'b'])).toBe(assemblyBundleKey('asm', ['b', 'a']))
  })

  it('changes when a leaf part key changes and not when an unrelated part does', () => {
    const first = assemblyBundleKey('asm', [partBundleKey('leaf', []), partBundleKey('other', [])])
    const leafEdited = assemblyBundleKey('asm', [partBundleKey('leaf', ['file-new']), partBundleKey('other', [])])
    // An unrelated part is not in this assembly's child list at all.
    const unrelatedEdited = assemblyBundleKey('asm', [partBundleKey('leaf', []), partBundleKey('other', [])])
    expect(leafEdited).not.toBe(first)
    expect(unrelatedEdited).toBe(first)
  })
})
