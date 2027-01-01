// @vitest-environment node
//
// A multi-region extrude's caps are keyed by their OWN profile entities, never
// by the region's position in the loop order (plan bug-multi-region-cap-identity).
// A feature's only region has no key at all, so going from one region to several
// or back renames its cap; the cases below then ask that the pick still lands on
// it (plan bug-cap-pick-lost-on-sketch-edit).
//
// The report (MCP practice 02_cadquery cq-electronics rpi3b) found two faults on
// the same face: with three disjoint regions A, B, C an add-extrude named B's
// cap `g1`, so deleting A renamed B to `g0` and handed `g1` to C; a face sketch
// stored on B then resolved to C without a warning. And a multi-region cap's
// ancestral tokens were empty, so both caps fell back to the body-wide profile
// queries and could not be told apart by their lineage.
//
// Every case here is a real OCC build with the Rust sketch solver. Skips when
// either is absent.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../loadOcc'
import { SharedHarness } from '../sharedHarness'
import { setSketchSolver, resetSketchSolver } from '../../features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { type BuildResponse } from '../../builder'
import {
  isCapSideToken,
  isConstructionUuidId,
  makeAncestryQuery,
  parseAncestry,
} from '../../query'

const oc = await loadOcc()
const solveBytes = loadSolver()

type Feature = Record<string, unknown>
type Mesh = {
  face_data: Array<{ centroid: number[]; normal: number[]; surface_type: string; area?: number }>
  face_queries: string[]
  face_uuids: (string | null)[]
}

const CHIP_SIZE = 4
const CHIP_DISTANCE = 1
const PLATE_TOP = 2
const PLATE_DISTANCE = 60
// The report's three chips, one per authored prefix.
const CHIP_X: Record<string, number> = { a: -20, b: 0, c: 20 }

/** One axis-aligned rectangle on a datum plane with its own entity prefix. */
function rectEntities(prefix: string, cx: number, cy: number, w = CHIP_SIZE, h = CHIP_SIZE) {
  const entities = [
    { id: `${prefix}_bottom`, kind: 'line' as const },
    { id: `${prefix}_right`, kind: 'line' as const },
    { id: `${prefix}_top`, kind: 'line' as const },
    { id: `${prefix}_left`, kind: 'line' as const },
  ]
  const x0 = cx - w / 2
  const x1 = cx + w / 2
  const y0 = cy - h / 2
  const y1 = cy + h / 2
  const initial = {
    [`${prefix}_bottom`]: [x0, y0, x1, y0],
    [`${prefix}_right`]: [x1, y0, x1, y1],
    [`${prefix}_top`]: [x1, y1, x0, y1],
    [`${prefix}_left`]: [x0, y1, x0, y0],
  }
  const constraints = [
    { id: `${prefix}_c1`, kind: 'coincident' as const, a: { entity: `${prefix}_bottom`, point: 'end' as const }, b: { entity: `${prefix}_right`, point: 'start' as const } },
    { id: `${prefix}_c2`, kind: 'coincident' as const, a: { entity: `${prefix}_right`, point: 'end' as const }, b: { entity: `${prefix}_top`, point: 'start' as const } },
    { id: `${prefix}_c3`, kind: 'coincident' as const, a: { entity: `${prefix}_top`, point: 'end' as const }, b: { entity: `${prefix}_left`, point: 'start' as const } },
    { id: `${prefix}_c4`, kind: 'coincident' as const, a: { entity: `${prefix}_left`, point: 'end' as const }, b: { entity: `${prefix}_bottom`, point: 'start' as const } },
    { id: `${prefix}_h1`, kind: 'horizontal' as const, target: { entity: `${prefix}_bottom` } },
    { id: `${prefix}_h2`, kind: 'horizontal' as const, target: { entity: `${prefix}_top` } },
    { id: `${prefix}_v1`, kind: 'vertical' as const, target: { entity: `${prefix}_right` } },
    { id: `${prefix}_v2`, kind: 'vertical' as const, target: { entity: `${prefix}_left` } },
    { id: `${prefix}_l1`, kind: 'length' as const, target: { entity: `${prefix}_bottom` }, value: w },
    { id: `${prefix}_l2`, kind: 'length' as const, target: { entity: `${prefix}_left` }, value: h },
  ]
  return { entities, initial, constraints }
}

/** A sketch carrying the named rectangles in the given authoring order. */
function chipsSketch(id: string, prefixes: string[], plane = '@builtin_plane_top'): Feature {
  const rects = prefixes.map((prefix, i) =>
    rectEntities(prefix, CHIP_X[prefix] ?? -20 + i * 20, 0))
  return {
    id, kind: 'sketch', label: 'Chips', plane,
    entities: rects.flatMap((r) => r.entities),
    initial: Object.assign({}, ...rects.map((r) => r.initial)),
    constraints: rects.flatMap((r) => r.constraints),
  }
}

/** The 60 x 2 plate the add cases sit on. */
function plateFeatures(): Feature[] {
  const plate = rectEntities('plate', 0, 0, PLATE_DISTANCE, 20)
  return [
    { id: 'sk1', kind: 'sketch', label: 'Plate', plane: '@builtin_plane_top', ...plate },
    { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: PLATE_TOP, operation: 'new' } },
  ]
}

function chipExtrude(id: string, sketchId: string, operation: 'new' | 'add'): Feature {
  return { id, kind: 'extrude', extrude: { sketch: `@${sketchId}`, distance: CHIP_DISTANCE, operation } }
}

/** A union of a plate and three chips, the report's add shape. */
function plateAndChips(prefixes: string[]): Feature[] {
  return [
    ...plateFeatures(),
    { id: 'pl2', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_top', offset: PLATE_TOP } },
    chipsSketch('sk2', prefixes, '@pl2'),
    chipExtrude('ex2', 'sk2', 'add'),
  ]
}

function chipCapY(operation: 'new' | 'add'): number {
  return operation === 'add' ? PLATE_TOP + CHIP_DISTANCE : CHIP_DISTANCE
}

function allMeshes(result: BuildResponse): Mesh[] {
  return Object.values((result.bodies ?? {}) as Record<string, Record<string, unknown>>)
    .map((b) => b.mesh as Mesh | undefined)
    .filter((m): m is Mesh => m !== undefined)
}

/** The upward flat cap whose centroid sits at world (x, y). */
function capAt(result: BuildResponse, x: number, y: number): { uuid: string; query: string; centroid: number[] } {
  for (const mesh of allMeshes(result)) {
    const hit = mesh.face_data.findIndex((fd) =>
      fd.surface_type === 'flatface' &&
      fd.normal[1] > 0.99 &&
      Math.abs(fd.centroid[0] - x) < 1e-6 &&
      Math.abs(fd.centroid[1] - y) < 1e-6,
    )
    if (hit < 0) continue
    const uuid = mesh.face_uuids[hit]
    if (!uuid) throw new Error(`the cap at (${x}, ${y}) is unnamed`)
    return { uuid, query: mesh.face_queries[hit], centroid: mesh.face_data[hit].centroid }
  }
  throw new Error(`no upward cap at (${x}, ${y})`)
}


function ancestryOf(query: string): string[] {
  return parseAncestry(query)[0]
}

/** `sk2`'s entity tokens, one per rectangle prefix. */
function regionTokens(sketchId: string, prefix: string): string[] {
  return ['bottom', 'right', 'top', 'left']
    .map((side) => `@${sketchId}/${prefix}_${side}`)
    .sort()
}

function withoutUuid(query: string): string {
  const [ids, type] = parseAncestry(query)
  return makeAncestryQuery(ids.filter((id) => !isConstructionUuidId(id)), type)
}

/**
 * A face sketch on `query`, carrying one small circle so the solve has
 * geometry. Its resolved frame origin is the cap centroid; that is the fact the
 * report's silent jump moved.
 */
function probeSketch(id: string, query: string): Feature {
  return {
    id, kind: 'sketch', label: 'Probe', plane: query,
    entities: [{ id: 'mark', kind: 'circle' }],
    initial: { mark: [0, 0, 1] },
    constraints: [],
  }
}

function probeFrameOrigin(result: BuildResponse, id: string): number[] | undefined {
  const plane = (result.result as Record<string, Record<string, unknown>>)[id]?.plane_transform as
    | { origin?: number[] }
    | undefined
  return plane?.origin
}

describe.skipIf(!oc || !solveBytes)('multi-region cap identity (real OCC + Rust solver)', () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })

  const twoRegions = (): Feature[] => [chipsSketch('sk2', ['a', 'b']), chipExtrude('ex2', 'sk2', 'new')]
  const threeRegions = (): Feature[] => [chipsSketch('sk2', ['a', 'b', 'c']), chipExtrude('ex2', 'sk2', 'new')]

  it('RC1: deleting an earlier region leaves a later region cap uuid unchanged (new)', () => {
    const before = h.run({ features: threeRegions() })
    const bBefore = capAt(before, 0, chipCapY('new'))

    const after = h.run({ features: [chipsSketch('sk2', ['b', 'c']), chipExtrude('ex2', 'sk2', 'new')] })
    const bAfter = capAt(after, 0, chipCapY('new'))

    expect(bAfter.uuid).toBe(bBefore.uuid)
  })

  it('RC1: a stored cap query follows B, never jumps to C, after A is deleted (new)', () => {
    const before = h.run({ features: threeRegions() })
    const bBefore = capAt(before, 0, chipCapY('new'))
    const cBefore = capAt(before, 20, chipCapY('new'))
    expect(cBefore.uuid).not.toBe(bBefore.uuid)

    const after = h.run({
      features: [chipsSketch('sk2', ['b', 'c']), chipExtrude('ex2', 'sk2', 'new'), probeSketch('sk7', bBefore.query)],
    })
    expect(h.res(after, 'ex2').status).toBe('ok')
    const origin = probeFrameOrigin(after, 'sk7')
    expect(origin, 'the probe face sketch resolved').toBeDefined()
    expect(origin![0], 'sk7 stays on B').toBeCloseTo(0, 6)
    expect(origin![0], 'sk7 did not jump to C').not.toBeCloseTo(20, 6)
  })

  it('RC1: inserting a region before B leaves B cap uuid unchanged', () => {
    const before = h.run({ features: twoRegions() })
    const bBefore = capAt(before, 0, chipCapY('new'))

    // B is authored first now, so it is the earlier region in the loop order.
    const after = h.run({ features: [chipsSketch('sk2', ['b', 'a']), chipExtrude('ex2', 'sk2', 'new')] })
    const bAfter = capAt(after, 0, chipCapY('new'))

    expect(bAfter.uuid).toBe(bBefore.uuid)
  })

  it('RC1: a pick on a region cap stays on that region across 1 <-> N', () => {
    const oneRegion = (): Feature[] => [chipsSketch('sk2', ['a']), chipExtrude('ex2', 'sk2', 'new')]
    const aOne = capAt(h.run({ features: oneRegion() }), CHIP_X.a, chipCapY('new'))
    const aTwo = capAt(h.run({ features: twoRegions() }), CHIP_X.a, chipCapY('new'))

    const grown = h.run({ features: [...twoRegions(), probeSketch('sk7', aOne.query)] })
    expect(probeFrameOrigin(grown, 'sk7')![0]).toBeCloseTo(CHIP_X.a, 6)
    const shrunk = h.run({ features: [...oneRegion(), probeSketch('sk7', aTwo.query)] })
    expect(probeFrameOrigin(shrunk, 'sk7')![0]).toBeCloseTo(CHIP_X.a, 6)
    // The name of the lone cap is the same every time there is one region.
    expect(capAt(shrunk, CHIP_X.a, chipCapY('new')).uuid).toBe(aOne.uuid)
  })

  it('RC1: deleting an earlier region on an add leaves B cap unchanged, and the query follows B', () => {
    const before = h.run({ features: plateAndChips(['a', 'b', 'c']) })
    const bBefore = capAt(before, 0, chipCapY('add'))
    expect(ancestryOf(bBefore.query)).toContain('@sk2/b_bottom')

    const after = h.run({
      features: [...plateAndChips(['b', 'c']), probeSketch('sk7', bBefore.query)],
    })
    expect(h.res(after, 'ex2').status).toBe('ok')
    const bAfter = capAt(after, 0, chipCapY('add'))
    expect(bAfter.uuid).toBe(bBefore.uuid)
    expect(probeFrameOrigin(after, 'sk7')![0]).toBeCloseTo(0, 6)
    expect(capAt(after, 20, chipCapY('add')).uuid).not.toBe(bBefore.uuid)
  })

  it('RC2: each cap names its own region, never another region or the target body (new and add)', () => {
    for (const operation of ['new', 'add'] as const) {
      const spec = operation === 'new'
        ? { features: threeRegions() }
        : { features: plateAndChips(['a', 'b', 'c']) }
      const result = h.run(spec)
      const b = capAt(result, CHIP_X.b, chipCapY(operation))
      const c = capAt(result, CHIP_X.c, chipCapY(operation))

      expect(ancestryOf(b.query).filter((id) => id.startsWith('@sk2/')), `B cap ancestry (${operation})`)
        .toEqual(regionTokens('sk2', 'b'))
      expect(ancestryOf(b.query).filter((id) => id.startsWith('@sk1/')), `B cap has no target tokens (${operation})`)
        .toEqual([])
      expect(ancestryOf(c.query).filter((id) => id.startsWith('@sk2/')), `C cap ancestry (${operation})`)
        .toEqual(regionTokens('sk2', 'c'))
      expect(ancestryOf(b.query)).not.toEqual(ancestryOf(c.query))
    }
  })

  it('RC1/RC2: a 180 degree revolve fan-out keys its caps by the region, not the group order', () => {
    const axis = {
      id: 'skax', kind: 'sketch', label: 'Axis', plane: '@builtin_plane_front',
      entities: [{ id: 'ax', kind: 'line' }],
      initial: { ax: [0, 0, 0, 1] }, constraints: [],
    }
    // Disjoint rectangles to one side of the Y axis; a 180 degree revolve puts
    // the far cap at the mirrored x.
    const at: Record<string, number> = { a: 5, b: 15, c: 25 }
    const sketch = (prefixes: string[]): Feature => {
      const rects = prefixes.map((p) => rectEntities(p, at[p], 0, 2, 2))
      return {
        id: 'skr', kind: 'sketch', label: 'Profiles', plane: '@builtin_plane_front',
        entities: rects.flatMap((r) => r.entities),
        initial: Object.assign({}, ...rects.map((r) => r.initial)),
        constraints: rects.flatMap((r) => r.constraints),
      }
    }
    const revolve = (angle: number): Feature => ({
      id: 'rv1', kind: 'revolve', angle, axis: '@skax/ax', operation: 'new', sketch: '@skr',
    })

    const endCap = (result: BuildResponse, x: number) => {
      for (const mesh of allMeshes(result)) {
        const hit = mesh.face_data.findIndex((fd) =>
          fd.surface_type === 'flatface' &&
          Math.abs(fd.normal[2]) > 0.99 &&
          Math.abs(fd.centroid[0] - x) < 1e-6,
        )
        if (hit < 0) continue
        const uuid = mesh.face_uuids[hit]
        if (!uuid) throw new Error(`the revolve cap at x=${x} is unnamed`)
        return { uuid, query: mesh.face_queries[hit] }
      }
      throw new Error(`no revolve cap at x=${x}`)
    }

    const before = h.run({ features: [axis, sketch(['a', 'b', 'c']), revolve(180)] })
    expect(h.res(before, 'rv1').status).toBe('ok')
    const bBefore = endCap(before, -15)

    const after = h.run({ features: [axis, sketch(['b', 'c']), revolve(180)] })
    expect(h.res(after, 'rv1').status).toBe('ok')
    expect(endCap(after, -15).uuid).toBe(bBefore.uuid)
    expect(ancestryOf(bBefore.query).filter((id) => id.startsWith('@skr/'))).toEqual(regionTokens('skr', 'b'))
  })

  it('a pick stored without its side has no hand-off and goes red', () => {
    // The dead name alone says nothing about which face it was.
    const b = capAt(h.run({ features: threeRegions() }), CHIP_X.b, chipCapY('new'))
    const [ids, type] = parseAncestry(b.query)
    const sideless = makeAncestryQuery(ids.filter((id) => !isCapSideToken(id)), type)
    const one = h.run({
      features: [chipsSketch('sk2', ['b']), chipExtrude('ex2', 'sk2', 'new'), probeSketch('sk7', sideless)],
    })
    expect(h.res(one, 'sk7').status).toBe('exception')
    expect(String(h.res(one, 'sk7').exception)).toContain('no longer resolves')
  })

  it('a fresh cap query resolves through its own UUID, and its uuid differs from its stripped-ancestry answer', () => {
    const result = h.run({ features: plateAndChips(['a', 'b']) })
    const b = capAt(result, 0, chipCapY('add'))
    expect(afterUuid(b.query)).toBe(b.uuid)
    // The ancestral net is still usable: it reaches B (possibly among siblings),
    // never a foreign branch.
    expect(ancestryOf(b.query)).toContain('@sk2/b_bottom')
    expect(withoutUuid(b.query).startsWith('?')).toBe(true)
  })
})

/** The `@u|` uuid token of a query, or null. */
function afterUuid(query: string): string | null {
  const [ids] = parseAncestry(query)
  const token = ids.find((id) => id.startsWith('@u|'))
  return token === undefined ? null : token.slice(3)
}
