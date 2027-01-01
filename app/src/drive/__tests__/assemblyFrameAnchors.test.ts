// @vitest-environment node
//
// A part's own frame as mate refs: the bare Origin/Top/Front/Right names the
// drive resolves, and what the mate solver does with them. The frame is minted
// as planes, so an axis-reading fixed mate accepts Origin; a vertex point
// anchor is still refused. The bundles are injected (no OCC), so these cases
// pin the drive and the solver boundary, not tessellation.

import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import type { PartDoc } from '@/types/cad'
import {
  anchorByDescriptor, anchorIdByDescriptor, partFrameAnchorId, PART_FRAME_ANCHORS,
  toPartBundle, type PartBundle,
} from '@/kernel/partBundle'
import { AssemblySession } from '@/session/assemblySession'
import { findMate } from '@/utils/assemblyMutations'
import { makeEchoSolver } from '@/kernel/solveAssemblyTestUtils'
import { loadPkgNodeExport, PKG_MATE } from '@/wasm-kernel/loadPkgNode'
import type { AssemblyWireMutation, DriveMateOffset } from '../assemblyMutationCatalog'
import {
  createHeadlessAssembly,
  emptyDriveAssemblyDoc,
  setMateSolver,
  type AssemblyScriptStep,
  type InjectedBundle,
} from '../headlessAssembly'
import { mateFrames } from '../assemblyOutcome'

const solveMate = loadPkgNodeExport<(input: Uint8Array) => Uint8Array>('solve_mate_bytes', PKG_MATE)
const describeSolve = solveMate ? describe : describe.skip

function partDoc(id: string): PartDoc {
  return { version: 1, kind: 'part', features: [{ id, kind: 'sketch' }] } as PartDoc
}

/** A bundle with the part frame and one empty body: the smallest placed part. */
function frameBundle(docId: string): PartBundle {
  return toPartBundle(docId, 'h', {
    body_1: { id: 'body_1', created_by: 'ex1', modified_by: [] },
  })
}

function sessionWith(ids: string[], bundleFor: (docId: string) => PartBundle = frameBundle) {
  return createHeadlessAssembly({
    doc: emptyDriveAssemblyDoc(),
    parts: new Map(ids.map(id => [id, partDoc(id)])),
    bundleSource: async (docId): Promise<InjectedBundle> => ({ bundle: bundleFor(docId), bodies: {} }),
  })
}

function addPart(
  handle: string,
  part: string,
  opts: { fixed?: boolean; position?: [number, number, number] } = {},
): AssemblyScriptStep {
  const mutation: AssemblyWireMutation = {
    type: 'add_part', handle, part,
    ...(opts.fixed !== undefined && { fixed: opts.fixed }),
    ...(opts.position !== undefined && { position: opts.position }),
  }
  return { mutation }
}

/** A mate between the two part-frame anchors of the `a` and `b` instances. */
function frameMate(
  featureId: string,
  anchorA: string,
  anchorB: string,
  offset?: DriveMateOffset,
): AssemblyScriptStep {
  const mutation: AssemblyWireMutation = {
    type: 'add_mate', featureId, kind: 'fixed',
    ref_a: { part: 'a', anchor: anchorA },
    ref_b: { part: 'b', anchor: anchorB },
    ...(offset !== undefined && { offset }),
  }
  return { mutation }
}

afterEach(() => {
  setMateSolver(null)
})

describe('part-frame mate refs', () => {
  it('resolves Origin from the drive and names the stored anchor in the reply', async () => {
    setMateSolver(makeEchoSolver())
    const session = sessionWith(['div_a', 'div_b'])
    const outcome = await session.run([
      addPart('a', 'div_a', { fixed: true }),
      addPart('b', 'div_b', { position: [30, 0, 0] }),
      frameMate('m1', 'Origin', 'Origin', { x: 28 }),
    ])
    expect(outcome.ok).toBe(true)

    const originId = partFrameAnchorId('Origin')!
    expect(findMate(session.getDoc(), 'm1')!.ref_a).toMatchObject({
      anchor: originId,
      anchor_descriptor: { geom_hash: 'part-frame/origin', kind: 'plane', created_by: '', point: [0, 0, 0] },
    })

    // 3.3: the reply's frame names the stored anchor id beside its pose.
    const frames = mateFrames(session.getDoc(), session.lastSolve()!)
    expect(frames.m1.ref_a!.anchor).toBe(originId)
    expect(frames.m1.ref_b!.anchor).toBe(originId)
  })

  // The regression: a frame mate is written fine and could never be opened
  // again, because the loader refused the empty `created_by` on the stored
  // descriptor. The reopen below is the same call the editor and the drive's
  // next request make.
  it('reopens a document whose mate names a part frame', async () => {
    setMateSolver(makeEchoSolver())
    const session = sessionWith(['div_a', 'div_b'])
    const outcome = await session.run([
      addPart('a', 'div_a', { fixed: true }),
      addPart('b', 'div_b', { position: [30, 0, 0] }),
      frameMate('m1', 'Right', 'Right'),
    ])
    expect(outcome.ok).toBe(true)
    const written = session.getDoc()
    session.dispose()

    const fresh = new AssemblySession()
    try {
      const reopened = fresh.open(written)
      expect(reopened.ok, reopened.ok ? '' : `${reopened.field}: ${reopened.message}`).toBe(true)
      const ref = findMate(fresh.doc()!, 'm1')!.ref_a
      const rightId = partFrameAnchorId('Right')!
      expect(ref.anchor).toBe(rightId)
      // The stored descriptor is the only key a fresh bundle has: the frame is
      // re-found by its fixed part-frame hash, with no cache from the write.
      expect(ref.anchor_descriptor!.geom_hash).toBe('part-frame/right')
      const bundleAnchors = { [rightId]: PART_FRAME_ANCHORS['Right'] }
      expect(anchorIdByDescriptor(bundleAnchors, ref.anchor_descriptor!)).toBe(rightId)
      expect(anchorByDescriptor(bundleAnchors, ref.anchor_descriptor!)?.point).toEqual([0, 0, 0])
    } finally {
      fresh.close()
    }
  })

  it('still refuses a vertex point anchor on a fixed mate', async () => {
    setMateSolver(makeEchoSolver())
    const vertexId = 'a_vertex'
    const session = sessionWith(['vert_a', 'vert_b'], (docId) => {
      const bundle = frameBundle(docId)
      bundle.anchors[vertexId] = {
        kind: 'point', point: [5, 0, 0], axis: [0, 0, 1], geom_hash: '@u|v', created_by: '',
      }
      bundle.partAnchors = {
        ...(bundle.partAnchors ?? {}),
        body_1: [...(bundle.partAnchors?.body_1 ?? []), vertexId],
      }
      return bundle
    })
    const outcome = await session.run([
      addPart('a', 'vert_a', { fixed: true }),
      addPart('b', 'vert_b'),
      // The driven path still stores the ref; the solve is the guard.
      {
        mutation: {
          type: 'add_mate', featureId: 'm1', kind: 'fixed',
          ref_a: { part: 'a', anchor: 'Origin' },
          ref_b: { part: 'b', anchor: vertexId },
        },
      },
    ])
    // A refused mate is data, not a failed call.
    expect(outcome.ok).toBe(true)
    expect(session.lastSolve()!.status.mates.m1).toMatchObject({
      stale: true,
      error: 'a fixed mate needs an axis: pick this point from a face or edge so it takes that axis',
    })
  })

  it('solves the vertex fixed mate once axis_from names a face on the same part', async () => {
    setMateSolver(makeEchoSolver())
    const session = sessionWith(['vert_a', 'vert_b'], vertexBundle)
    const outcome = await session.run([
      addPart('a', 'vert_a', { fixed: true }),
      addPart('b', 'vert_b'),
      {
        mutation: {
          type: 'add_mate', featureId: 'm1', kind: 'fixed',
          ref_a: { part: 'a', anchor: 'Origin' },
          ref_b: { part: 'b', anchor: VERTEX_ID, axis_from: { anchor: 'Top' } },
        },
      },
    ])
    expect(outcome.ok).toBe(true)
    const ref = findMate(session.getDoc(), 'm1')!.ref_b
    expect(ref.anchor).toBe(VERTEX_ID)
    expect(ref.axis_anchor).toBe(partFrameAnchorId('Top'))
    expect(ref.axis_descriptor?.kind).toBe('plane')
    expect(session.lastSolve()!.status.mates.m1).toMatchObject({ stale: false })
    // The pick snaps B so its borrowed Top normal meets A's Origin normal (+Z).
    // The reply reports that borrowed axis; the vertex's own +Z placeholder,
    // carried through the same quarter turn, would read along Y instead.
    const frames = mateFrames(session.getDoc(), session.lastSolve()!).m1
    const side = frames.ref_b!
    expect(side).toMatchObject({ anchor: VERTEX_ID, axis_anchor: partFrameAnchorId('Top'), kind: 'point' })
    expect(side.axis.map(Math.abs)).toEqual(frames.ref_a!.axis.map(Math.abs))
    expect(frames.ref_a!.axis).toEqual([0, 0, 1])
  })

  it('refuses an axis_from on another part, and on the assembly frame', async () => {
    setMateSolver(makeEchoSolver())
    const session = sessionWith(['vert_a', 'vert_b'], vertexBundle)
    const crossPart = await session.run([
      addPart('a', 'vert_a', { fixed: true }),
      addPart('b', 'vert_b'),
      {
        mutation: {
          type: 'add_mate', featureId: 'm1', kind: 'fixed',
          ref_a: { part: 'a', anchor: 'Origin' },
          ref_b: { part: 'b', anchor: VERTEX_ID, axis_from: { part: 'a', anchor: 'Top' } },
        },
      },
    ])
    expect(crossPart.ok).toBe(false)
    expect(JSON.stringify(crossPart)).toMatch(/same part/)

    const frame = await sessionWith(['vert_a'], vertexBundle).run([
      addPart('a', 'vert_a'),
      {
        mutation: {
          type: 'add_mate', featureId: 'm1', kind: 'fixed',
          ref_a: { part: '__assembly', anchor: 'AssemblyOrigin', axis_from: { anchor: 'AssemblyTop' } },
          ref_b: { part: 'a', anchor: 'Origin' },
        },
      },
    ])
    expect(frame.ok).toBe(false)
    expect(JSON.stringify(frame)).toMatch(/author their own axes/)
  })
})

const VERTEX_ID = 'a_vertex'

/** The frame bundle plus one vertex point anchor off the origin. */
function vertexBundle(docId: string): PartBundle {
  const bundle = frameBundle(docId)
  bundle.anchors[VERTEX_ID] = {
    kind: 'point', point: [5, 0, 0], axis: [0, 0, 1], geom_hash: '@u|v', created_by: '',
  }
  bundle.partAnchors = {
    ...(bundle.partAnchors ?? {}),
    body_1: [...(bundle.partAnchors?.body_1 ?? []), VERTEX_ID],
  }
  return bundle
}

describeSolve('the frame anchors solve with the real mate solver', () => {
  beforeEach(() => {
    if (solveMate) setMateSolver(solveMate)
  })

  it('mates two Top frames 5 apart along +Y in A\'s own frame', async () => {
    const session = sessionWith(['top_a', 'top_b'])
    const outcome = await session.run([
      addPart('a', 'top_a', { fixed: true }),
      addPart('b', 'top_b', { position: [30, -20, 0] }),
      frameMate('m1', 'Top', 'Top', 5),
    ])
    expect(outcome.ok).toBe(true)

    const solve = session.lastSolve()!
    expect(solve.status.mates.m1).toMatchObject({ stale: false })
    expect(solve.status.verdict).toBe('fully_constrained')
    // B's Origin lands 5 along A's Top normal (+Y): the whole placement is the
    // frame, no face centroid arithmetic.
    const b = solve.transforms.b
    expect(b.tx).toBeCloseTo(0, 6)
    expect(b.ty).toBeCloseTo(5, 6)
    expect(b.tz).toBeCloseTo(0, 6)
  }, 60_000)

  it('welds B\'s corner onto A\'s corner with both borrowing their Top normal', async () => {
    const session = sessionWith(['vert_a', 'vert_b'], vertexBundle)
    const outcome = await session.run([
      addPart('a', 'vert_a', { fixed: true }),
      addPart('b', 'vert_b', { position: [30, -20, 4] }),
      {
        mutation: {
          type: 'add_mate', featureId: 'm1', kind: 'fixed',
          ref_a: { part: 'a', anchor: VERTEX_ID, axis_from: { anchor: 'Top' } },
          ref_b: { part: 'b', anchor: VERTEX_ID, axis_from: { anchor: 'Top' } },
        },
      },
    ])
    expect(outcome.ok).toBe(true)
    const solve = session.lastSolve()!
    expect(solve.status.mates.m1).toMatchObject({ stale: false })
    expect(solve.status.verdict).toBe('fully_constrained')
    // The two corners (5, 0, 0) coincide in the world. With the normals
    // aligned (or opposed, by the captured flip), B's local +Y stays on the
    // world Y line: its quaternion turns about Y only.
    const b = solve.transforms.b
    const bx = b.qw * b.qw + b.qx * b.qx - b.qy * b.qy - b.qz * b.qz
    const by = 2 * (b.qx * b.qy + b.qw * b.qz)
    const bz = 2 * (b.qx * b.qz - b.qw * b.qy)
    expect(b.tx + 5 * bx).toBeCloseTo(5, 6)
    expect(b.ty + 5 * by).toBeCloseTo(0, 6)
    expect(b.tz + 5 * bz).toBeCloseTo(0, 6)
    const yAxisY = 1 - 2 * (b.qx * b.qx + b.qz * b.qz)
    expect(Math.abs(yAxisY)).toBeCloseTo(1, 6)
  }, 60_000)
})
