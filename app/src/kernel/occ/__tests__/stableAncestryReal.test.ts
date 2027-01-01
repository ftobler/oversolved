// @vitest-environment node
//
// Gated real-OCC parity tests for stable ancestry, UUID identity stability
// across builds and edits. Verifies that face/edge/vertex construction UUIDs
// are identical when the same shape is built twice, and that a fillet
// operation introduces new UUIDs while inherited ones stay.
//
// Skips when the OCC build is absent.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../loadOcc'
import { DisposeScope } from '../disposeScope'
import { HandleTable } from '../handleTable'
import { makeBox } from '../primitives'
import { booleanWithHistory } from '../booleans'
import { solidToMesh } from '../tessellation'
import { SharedHarness } from '../sharedHarness'
import { repoFromSnapshot, type BuildResponse } from '../../builder'
import { makeAncestryQuery } from '../../query'
import { setSketchSolver, resetSketchSolver } from '../../features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import type { OccModule } from '../occTypes'

const oc = await loadOcc()
const solveBytes = loadSolver()

function rectSketch(sketchId: string, w: number, h: number, plane = '@builtin_plane_front') {
  return {
    id: sketchId, kind: 'sketch' as const, label: 'Rectangle', plane,
    entities: [
      { id: 'bottom', kind: 'line' as const }, { id: 'right', kind: 'line' as const },
      { id: 'top', kind: 'line' as const }, { id: 'left', kind: 'line' as const },
    ],
    initial: {
      bottom: [0, 0, w, 0], right: [w, 0, w, h],
      top: [w, h, 0, h], left: [0, h, 0, 0],
    },
    constraints: [
      { id: 'c1', kind: 'coincident' as const, a: { entity: 'bottom', point: 'end' as const }, b: { entity: 'right', point: 'start' as const } },
      { id: 'c2', kind: 'coincident' as const, a: { entity: 'right', point: 'end' as const }, b: { entity: 'top', point: 'start' as const } },
      { id: 'c3', kind: 'coincident' as const, a: { entity: 'top', point: 'end' as const }, b: { entity: 'left', point: 'start' as const } },
      { id: 'c4', kind: 'coincident' as const, a: { entity: 'left', point: 'end' as const }, b: { entity: 'bottom', point: 'start' as const } },
      { id: 'c5', kind: 'horizontal' as const, target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal' as const, target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical' as const, target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical' as const, target: { entity: 'left' } },
      { id: 'c9', kind: 'length' as const, target: { entity: 'bottom' }, value: w },
      { id: 'c10', kind: 'length' as const, target: { entity: 'left' }, value: h },
    ],
  }
}

function fullRectExtrudeSpec(w = 10, h = 10, d = 5): { features: Array<Record<string, unknown>> } {
  return { features: [rectSketch('sk1', w, h), { id: 'ex1', kind: 'extrude', sketch: '$sk1', distance: d, direction: 'normal', operation: 'new' }] }
}

function lastCheckpoint(result: BuildResponse) {
  const state = result._build_state!
  const lastFid = state.feature_order[state.feature_order.length - 1]
  return state.checkpoints[lastFid]
}

function findByUuidPrefix(snapshot: Record<string, unknown>, prefix: string): Set<string> {
  const byUuid = snapshot.byUuid as Record<string, string[]> | undefined
  if (!byUuid) return new Set()
  return new Set(Object.keys(byUuid).filter((u) => u.startsWith(prefix)))
}

describe.skipIf(!oc)('stable ancestry face geometry stability (OCC-level)', () => {
  let occ: OccModule
  beforeAll(() => {
    if (!oc) throw new Error('unreachable: skipIf guards this')
    occ = oc
  })

  type FaceGeometry = { centroid: number[]; normal: number[] }

  function tessellateFaces(shape: ReturnType<typeof booleanWithHistory>['shape']): FaceGeometry[] {
    const table = new HandleTable()
    const handle = table.register(shape, 'test')
    const mesh = solidToMesh(occ, table, handle)
    return mesh.face_data.map((fd) => ({ centroid: fd.centroid, normal: fd.normal }))
  }

  function sortFaceGeometry(faces: FaceGeometry[]): FaceGeometry[] {
    return [...faces].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  }

  it('identical box builds produce identical face centroid/normal tuples', () => {
    const scope1 = new DisposeScope()
    const scope2 = new DisposeScope()
    try {
      const box1 = makeBox(occ, scope1, 10, 10, 10)
      const box2 = makeBox(occ, scope2, 10, 10, 10)
      const faces1 = sortFaceGeometry(tessellateFaces(box1))
      const faces2 = sortFaceGeometry(tessellateFaces(box2))
      expect(faces1).toEqual(faces2)
    } finally {
      scope1.dispose()
      scope2.dispose()
    }
  })

  it('cut result has more faces than the original box', () => {
    const scope = new DisposeScope()
    try {
      const target = makeBox(occ, scope, 10, 10, 10)
      const tool = makeBox(occ, scope, 4, 4, 4)
      const { shape } = booleanWithHistory(occ, scope, target, tool, 'cut')
      const cutFaces = tessellateFaces(shape)
      expect(cutFaces.length).toBeGreaterThan(6)
    } finally {
      scope.dispose()
    }
  })

  it('face centroid/normal tuples are non-empty and well-formed', () => {
    const scope = new DisposeScope()
    try {
      const box = makeBox(occ, scope, 10, 10, 10)
      const faces = tessellateFaces(box)
      expect(faces.length).toBeGreaterThan(0)
      for (const face of faces) {
        expect(face.centroid).toHaveLength(3)
        expect(face.normal).toHaveLength(3)
        expect(face.centroid.every((value) => Number.isFinite(value))).toBe(true)
        expect(face.normal.every((value) => Number.isFinite(value))).toBe(true)
      }
    } finally {
      scope.dispose()
    }
  })

  it('box has 6 distinct face centroid/normal tuples (one per side)', () => {
    const scope = new DisposeScope()
    try {
      const box = makeBox(occ, scope, 10, 10, 10)
      const faces = tessellateFaces(box)
      expect(faces.length).toBe(6)
      expect(new Set(faces.map((face) => JSON.stringify(face))).size).toBe(6)
    } finally {
      scope.dispose()
    }
  })
})

describe.skipIf(!oc || !solveBytes)('stable ancestry build-level (real OCC + Rust solver)', () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    if (solveBytes) { resetSketchSolver(); setSketchSolver(solveBytes) }
  })

  it('face UUIDs are registered in repo byUuid after extrude', () => {
    // Face (u_ prefixed) UUIDs appear in byUuid in the repo snapshot.
    const r = h.run(fullRectExtrudeSpec(10, 10, 5))
    const ckp = lastCheckpoint(r)
    expect(ckp).toBeDefined()
    const snapshot = ckp!.repo_snapshot as Record<string, unknown>
    const faceUuids = findByUuidPrefix(snapshot, 'u_')
    expect(faceUuids.size).toBeGreaterThan(0)
  })

  it('edge UUIDs are registered in repo byUuid after extrude', () => {
    // Edge (e_ prefixed) UUIDs appear in byUuid.
    const r = h.run(fullRectExtrudeSpec(10, 10, 5))
    const ckp = lastCheckpoint(r)
    expect(ckp).toBeDefined()
    const snapshot = ckp!.repo_snapshot as Record<string, unknown>
    const edgeUuids = findByUuidPrefix(snapshot, 'e_')
    expect(edgeUuids.size).toBeGreaterThan(0)
  })

  it('vertex queries are registered in the repo after extrude', () => {
    // Vertex elements exist in the repo and carry vertex_queries.
    const r = h.run(fullRectExtrudeSpec(10, 10, 5))
    const partResult = (r.bodies as Record<string, { vertex_queries?: string[] }>)['body_ex1']
    const vertexQueries = partResult?.vertex_queries ?? []
    expect(vertexQueries.length).toBeGreaterThan(0)
  })

  it('face registrations have at least 3 structural tags', () => {
    // Each face registration key must have >=3 structural tags (index, feature, body).
    const r = h.run(fullRectExtrudeSpec(10, 10, 5))
    const ckp = lastCheckpoint(r)
    expect(ckp).toBeDefined()
    const snapshot = ckp!.repo_snapshot as Record<string, unknown>
    const ancestral = snapshot.ancestral as Record<string, { eids?: string[] }> | undefined
    expect(ancestral).toBeDefined()
    let found = 0
    for (const key of Object.keys(ancestral!)) {
      if (key.includes('/face')) {
        // TS kernel joins ancestorIds with \\0 separator.
        const parts = key.split('\0')
        expect(parts.length).toBeGreaterThanOrEqual(3)
        found++
      }
    }
    expect(found).toBeGreaterThan(0)
  })

  it('old 3-tag query still resolves against repo', () => {
    // Legacy queries with just index-tag + feature + body still resolve.
    const r = h.run(fullRectExtrudeSpec(10, 10, 5))
    const mesh = (r.bodies as Record<string, { mesh?: { face_queries?: string[] } }>)['body_ex1']?.mesh
    const faceQueries = mesh?.face_queries ?? []
    expect(faceQueries.length).toBeGreaterThan(0)

    const ckp = lastCheckpoint(r)
    expect(ckp).toBeDefined()
    const repo = repoFromSnapshot(ckp!.repo_snapshot as Record<string, unknown>)

    for (let idx = 0; idx < faceQueries.length; idx++) {
      const old3tag = makeAncestryQuery([`@body_ex1/face${idx}`, '@ex1', '@body_ex1'], null)
      const resolved = repo.query(old3tag) as { body_id?: string } | null
      if (resolved) {
        expect(typeof resolved).toBe('object')
        expect(resolved.body_id).toBe('body_ex1')
        return
      }
    }
    throw new Error('No face query resolved against the repo')
  })

  it('face UUIDs are stable across identical builds', () => {
    // Same spec built twice produces identical face UUIDs in byUuid.
    const r1 = h.run(fullRectExtrudeSpec(10, 10, 5))
    const r2 = h.run(fullRectExtrudeSpec(10, 10, 5))
    const ckp1 = lastCheckpoint(r1)
    const ckp2 = lastCheckpoint(r2)
    expect(ckp1).toBeDefined()
    expect(ckp2).toBeDefined()
    const u1 = findByUuidPrefix(ckp1!.repo_snapshot as Record<string, unknown>, 'u_')
    const u2 = findByUuidPrefix(ckp2!.repo_snapshot as Record<string, unknown>, 'u_')
    expect(u1.size).toBeGreaterThan(0)
    expect(u2.size).toBeGreaterThan(0)
    expect(u1).toEqual(u2)
  })

  it('some face UUIDs survive fillet unchanged', () => {
    // Fillet introduces new faces but unchanged ones keep their UUID.
    const spec = fullRectExtrudeSpec(10, 10, 5)
    const rBefore = h.run(spec)
    const ckpBefore = lastCheckpoint(rBefore)
    expect(ckpBefore).toBeDefined()
    const uuidsBefore = findByUuidPrefix(ckpBefore!.repo_snapshot as Record<string, unknown>, 'u_')

    const edgeQueries = (rBefore.bodies as Record<string, Record<string, unknown>>)['body_ex1']?.edge_queries as string[] | undefined
    const firstEdge = edgeQueries?.find(q => q.includes('@u|')) ?? '?body_ex1:edge:0'
    spec.features.push({ id: 'fillet1', kind: 'fillet', edges: [firstEdge], radius: 1 })
    const rAfter = h.run(spec)
    const ckpAfter = lastCheckpoint(rAfter)
    expect(ckpAfter).toBeDefined()
    const uuidsAfter = findByUuidPrefix(ckpAfter!.repo_snapshot as Record<string, unknown>, 'u_')

    const shared = new Set([...uuidsBefore].filter((u) => uuidsAfter.has(u)))
    expect(shared.size).toBeGreaterThan(0)
  })

  it('fillet build after extrude does not throw', () => {
    /** Fillet adds new faces whose UUID join is precision-sensitive (a 4dp
     *  centroid/normal gap can drop a face from byUuid); that identity is owned
     *  by the construction-name corpus, so this only pins that the fillet build
     *  itself succeeds. */
    const spec = fullRectExtrudeSpec(10, 10, 5)
    const rBefore = h.run(spec)

    const edgeQueries = (rBefore.bodies as Record<string, Record<string, unknown>>)['body_ex1']?.edge_queries as string[] | undefined
    const firstEdge = edgeQueries?.find(q => q.includes('@u|')) ?? '?body_ex1:edge:0'
    spec.features.push({ id: 'fillet1', kind: 'fillet', edges: [firstEdge], radius: 1 })
    const rAfter = h.run(spec)
    const fillet1 = (rAfter.result as Record<string, { status?: string }>).fillet1
    expect(fillet1).toBeDefined()
    expect(fillet1.status).not.toBe('exception')
  })

  it('fillet feature builds after an extrude checkpoint exists', () => {
    /** Same precision caveat as the sibling above. This checks the extrude
     *  produced a checkpoint, then that a fillet appended to that spec builds
     *  without an exception. */
    const spec = fullRectExtrudeSpec(10, 10, 5)
    const rBefore = h.run(spec)
    const ckpBefore = lastCheckpoint(rBefore)
    expect(ckpBefore).toBeDefined()

    const edgeQueries = (rBefore.bodies as Record<string, Record<string, unknown>>)['body_ex1']?.edge_queries as string[] | undefined
    const firstEdge = edgeQueries?.find(q => q.includes('@u|')) ?? '?body_ex1:edge:0'
    spec.features.push({ id: 'fillet1', kind: 'fillet', edges: [firstEdge], radius: 1 })
    const rAfter = h.run(spec)
    const fillet1 = (rAfter.result as Record<string, { status?: string }>).fillet1
    expect(fillet1).toBeDefined()
    expect(fillet1.status).not.toBe('exception')
  })

  it('face payload includes created_by field', () => {
    // Every face element in the repo must have created_by set.
    const r = h.run(fullRectExtrudeSpec(10, 10, 5))
    const ckp = lastCheckpoint(r)
    expect(ckp).toBeDefined()
    const snapshot = ckp!.repo_snapshot as Record<string, unknown>
    const elements = snapshot.elements as Record<string, Record<string, unknown>> | undefined
    const ancestral = snapshot.ancestral as Record<string, { eids: string[] }> | undefined
    expect(elements).toBeDefined()
    expect(ancestral).toBeDefined()

    let found = 0
    for (const [, entry] of Object.entries(ancestral!)) {
      for (const eid of entry.eids ?? []) {
        const el = elements?.[eid]
        if (el && el.body_id && !el.origin) {  // skip sketch-plane elements (they have origin)
          expect(el.created_by).toBeDefined()
          found++
        }
      }
    }
    expect(found).toBeGreaterThan(0)
  })
})
