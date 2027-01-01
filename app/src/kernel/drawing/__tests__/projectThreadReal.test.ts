// @vitest-environment node
//
// The drawing projection's cosmetic thread table (real OCC): a tapped hole's
// bore is found by the UUID its face query carries, and the row hands the
// drawing where the run starts, its axis and both radii. HLR itself draws only
// the bore, so this table is the whole source of the thread representation.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { projectViews } from '../projectViews'
import { decodeDvp, type DvpProjection } from '../dvpCodec'
import {
  FOUR_VIEWS, FRAMES, circleSketch, extrude, installProjectionKernel, oc, rectSketch, solveBytes, threadedPlate,
} from './projectTestUtils'
import { queryUuids } from '../../markSites'
import { makeTransform, rotateVector, quatFromAxisAngle } from '@/utils/transform3d'
import { runEphemeralBuild } from '../../solveLocally'
import type { PartResult, SketchData } from '@/types/cad'

async function project(spec: Record<string, unknown>, unitToMm = 1): Promise<DvpProjection[]> {
  const result = await projectViews(spec, undefined, FOUR_VIEWS, [], unitToMm)
  expect(result, 'OCC unavailable').not.toBeNull()
  return result!.projections.map(bytes => decodeDvp(bytes!))
}

async function cylinderQuery(spec: Record<string, unknown>, radius: number): Promise<string> {
  const query = await runEphemeralBuild(spec, undefined, built => {
    const part = (built.response.bodies as Record<string, PartResult>).body_ex1
    const mesh = part.mesh as {
      face_data: Array<{ surface_type?: string; surface_frame?: { radius?: number } }>
      face_queries: Array<string | null>
    }
    const at = mesh.face_data.findIndex((face) =>
      face.surface_type === 'cylinderface' && Math.abs((face.surface_frame?.radius ?? -1) - radius) < 1e-6)
    return at < 0 ? '' : (mesh.face_queries[at] ?? '')
  })
  if (!query) throw new Error(`no cylinder face of radius ${radius}`)
  return query
}

describeReal('cosmetic thread rows in the projection (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  it('emits one row on the bore face for every view, with the major radius and tapped depth', async () => {
    const spec = threadedPlate()
    const boreUuids = await runEphemeralBuild(spec, undefined, (built) => {
      const results = built.response.result as Record<string, SketchData>
      return results.h1.thread!.sites[0].wall_uuids
    })
    expect(boreUuids).toHaveLength(1)
    const views = await project(spec)
    for (const [index, dvp] of views.entries()) {
      expect(dvp.threads, `view ${index}`).toHaveLength(1)
      const row = dvp.threads![0]
      const face = dvp.faces[row.face]
      expect(face.surface).toBe('cylinderface')
      expect(queryUuids(face.query)).toContain(boreUuids![0])
      expect(row.major).toBeCloseTo(3, 9)
      expect(row.minor).toBeCloseTo(2.5, 9)
      expect(row.length).toBeCloseTo(8, 9)
      expect(row.mark).toEqual({ type: 'thread', nominal: 6, pitch: 1 })
      expect(row.wall).toBeCloseTo(2.5, 9)
      expect(row.external).toBe(false)
      expect(row.center[0]).toBeCloseTo(20, 9)
      expect(row.center[1]).toBeCloseTo(15, 9)
      expect(Math.abs(row.axis[2])).toBeCloseTo(1, 9)
    }
  })

  it('gives the radii and length in inches for an inch document', async () => {
    const [front] = await project(threadedPlate({ inch: true }), 25.4)
    expect(front.threads).toHaveLength(1)
    const row = front.threads![0]
    // The table's nominal is metric: 6 mm is 3 / 25.4 in as a radius.
    expect(row.major).toBeCloseTo(3 / 25.4, 9)
    expect(row.minor).toBeCloseTo(2.5 / 25.4, 9)
    expect(row.length).toBeCloseTo(8 / 25.4, 9)
  })

  it('emits one row for a bore a slot split into two pieces', async () => {
    const spec = threadedPlate({ slot: true })
    const pieces = await runEphemeralBuild(spec, undefined, (built) => {
      const results = built.response.result as Record<string, SketchData>
      return results.h1.thread!.sites[0].wall_uuids.length
    })
    expect(pieces, 'the slot must split the bore for this test to mean anything').toBeGreaterThan(1)
    const [front] = await project(spec)
    expect(front.threads).toHaveLength(1)
    // Both pieces are bore faces of the view, yet only the first is a row.
    const bore = front.faces.filter(face => face.surface === 'cylinderface' && queryUuids(face.query).length > 0)
    expect(bore.length).toBeGreaterThan(1)
  })

  it('emits an external row for a marked shaft in every view', async () => {
    const base = { features: [circleSketch('sk1', 0, 0, 10), extrude('sk1', 'ex1', 20)] }
    const skin = await runEphemeralBuild(base, undefined, (built) => {
      const part = (built.response.bodies as Record<string, PartResult>).body_ex1
      const mesh = part.mesh as { face_data: Array<{ surface_type?: string }>; face_queries: string[] }
      const at = mesh.face_data.findIndex(face => face.surface_type === 'cylinderface')
      return at < 0 ? '' : mesh.face_queries[at]
    })
    expect(skin).toBeTruthy()
    const spec = {
      ...base,
      features: [
        ...(base.features as Record<string, unknown>[]),
        {
          id: 'sm1', kind: 'surface_mark',
          surface_mark: { faces: [skin], mark: { type: 'thread', nominal: 10, pitch: 1.5 } },
        },
      ],
    }
    const wallUuid = await runEphemeralBuild(spec, undefined, (built) => {
      const results = built.response.result as Record<string, SketchData>
      return results.sm1.thread!.sites[0].wall_uuids[0]
    })
    expect(wallUuid).toBeTruthy()
    const views = await project(spec)
    for (const [index, dvp] of views.entries()) {
      expect(dvp.threads, `view ${index}`).toHaveLength(1)
      const row = dvp.threads![0]
      const face = dvp.faces[row.face]
      expect(face.surface).toBe('cylinderface')
      expect(queryUuids(face.query)).toContain(wallUuid!)
      expect(row.external).toBe(true)
      expect(row.wall).toBeCloseTo(5, 9)
      expect(row.major).toBeCloseTo(5, 9)
      expect(row.minor).toBeCloseTo(4.25, 9)
      expect(row.length).toBeCloseTo(20, 9)
      expect(row.mark).toEqual({ type: 'thread', nominal: 10, pitch: 1.5 })
    }
  })

  it('emits a knurl row with its pattern, pitch and finished wall in every view', async () => {
    const base = { features: [circleSketch('sk1', 0, 0, 10), extrude('sk1', 'ex1', 20)] }
    const skin = await cylinderQuery(base, 5)
    const spec = {
      ...base,
      features: [
        ...(base.features as Record<string, unknown>[]),
        {
          id: 'sm1', kind: 'surface_mark',
          surface_mark: { faces: [skin], mark: { type: 'knurl', pattern: 'diamond', pitch: 0.8 } },
        },
      ],
    }
    const views = await project(spec)
    for (const [index, dvp] of views.entries()) {
      expect(dvp.threads, `view ${index}`).toHaveLength(1)
      const row = dvp.threads![0]
      expect(row.mark).toEqual({ type: 'knurl', pattern: 'diamond', pitch: 0.8 })
      expect(row.external).toBe(true)
      expect(row.wall).toBeCloseTo(5, 9)
      expect(row.minor).toBeCloseTo(5, 9)
      expect(row.major).toBeCloseTo(5, 9)
      expect(row.length).toBeCloseTo(20, 6)
    }
  })

  it('emits an internal row for a bore marked after an extrude cut', async () => {
    const base = {
      features: [
        rectSketch('sk1', 40, 30),
        extrude('sk1', 'ex1', 20),
        circleSketch('skBore', 20, 15, 5, '@builtin_plane_front'),
        extrude('skBore', 'cut1', 25, 'cut'),
      ],
    }
    const face = await cylinderQuery(base, 2.5)
    const spec = {
      ...base,
      features: [
        ...(base.features as Record<string, unknown>[]),
        {
          id: 'sm1', kind: 'surface_mark',
          surface_mark: { faces: [face], mark: { type: 'thread', nominal: 6, pitch: 1 } },
        },
      ],
    }
    const views = await project(spec)
    for (const [index, dvp] of views.entries()) {
      expect(dvp.threads, `view ${index}`).toHaveLength(1)
      const row = dvp.threads![0]
      expect(row.external).toBe(false)
      expect(row.wall).toBeCloseTo(2.5, 9)
      expect(row.major).toBeCloseTo(3, 9)
      expect(row.minor).toBeCloseTo(2.5, 9)
      expect(row.length).toBeCloseTo(20, 6)
      expect(row.mark).toEqual({ type: 'thread', nominal: 6, pitch: 1 })
    }
  })

  it.each([
    { nominal: 7, pitch: 1, minor: 3 },
    { nominal: 10, pitch: 0.75, minor: 9.25 / 2 },
  ])('draws the free size M$nominal x $pitch on a marked shaft', async ({ nominal, pitch, minor }) => {
    const base = {
      features: [
        circleSketch('sk1', 0, 0, 10),
        extrude('sk1', 'ex1', 20),
      ],
    }
    const face = await cylinderQuery(base, 5)
    const spec = {
      ...base,
      features: [
        ...(base.features as Record<string, unknown>[]),
        {
          id: 'sm1', kind: 'surface_mark',
          surface_mark: { faces: [face], mark: { type: 'thread', nominal, pitch } },
        },
      ],
    }
    const views = await project(spec)
    for (const [index, dvp] of views.entries()) {
      expect(dvp.threads, `view ${index}`).toHaveLength(1)
      const row = dvp.threads![0]
      expect(row.external).toBe(true)
      expect(row.wall).toBeCloseTo(5, 9)
      expect(row.major).toBeCloseTo(nominal / 2, 9)
      expect(row.minor).toBeCloseTo(minor, 9)
      expect(row.length).toBeCloseTo(20, 6)
      expect(row.mark).toEqual({ type: 'thread', nominal, pitch })
    }
  })

  it('emits nothing for a part with no thread', async () => {
    const plain = threadedPlate()
    const hole = (plain.features as Record<string, Record<string, unknown>>[])[3].hole
    delete hole.thread
    delete hole.thread_depth
    const [front] = await project(plain)
    expect(front.threads).toEqual([])
  })

  it('poses an assembly instance thread with its transform', async () => {
    const spec = { ...threadedPlate(), id: 'part-threaded' }
    const rotation = quatFromAxisAngle([1, 0, 0], Math.PI / 2)
    const transform = makeTransform([100, 0, 0], rotation)
    const result = await projectViews({}, undefined, [FRAMES.front], [], 1, {
      kind: 'assembly',
      parts: [{ path: 'inst', spec: spec as never, transform }],
    })
    expect(result).not.toBeNull()
    const dvp = decodeDvp(result!.projections[0]!)
    expect(dvp.threads).toHaveLength(1)
    const row = dvp.threads![0]
    const turned = rotateVector(rotation, [20, 15, 0])
    expect(row.center[0]).toBeCloseTo(turned[0] + 100, 9)
    expect(row.center[1]).toBeCloseTo(turned[1], 9)
    expect(row.center[2]).toBeCloseTo(turned[2], 9)
    const axis = rotateVector(rotation, [0, 0, 1])
    for (let i = 0; i < 3; i++) expect(Math.abs(row.axis[i])).toBeCloseTo(Math.abs(axis[i]), 9)
    expect(row.length).toBeCloseTo(8, 9)
    expect(row.mark).toEqual({ type: 'thread', nominal: 6, pitch: 1 })
  })
})
