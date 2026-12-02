// The `select` sheet predicate (spine, "MCP surface"): roles read from the
// body's own role tables by UUID, never by geometry. A panel filter names the
// fixed panel or a face query; an untracked body is refused with the hint.

import { describe, it, expect } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { SharedHarness } from '@/kernel/occ/sharedHarness'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { selectByPredicate, validateSelector } from '@/kernel/select'
import type { PartResult } from '@/types/cad'
import { flatFaceQuery, fixedFaceQuery, PLATE_DOC, type Dict } from '@/kernel/sheet/__fixtures__/trackedParts'
import { stripPartDoc } from '@/kernel/sheet/__fixtures__/partDocs'

const installed = occInstalled()
const oc = installed ? await loadOcc() : null
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc !== null && solveBytes !== null

/** An L: two panels and one bend, the same shape the start suite converts. */
function lDoc(width = 40): Dict {
  return stripPartDoc([[0, 0], [49, 0], [49, 29]], [0, 3, 0], 2, width) as unknown as Dict
}

function tracked(doc: Dict, face: string): Dict {
  return {
    ...doc,
    features: [
      ...(doc.features as Dict[]),
      {
        id: 'sm1', kind: 'sheet_metal_start', label: 'Convert',
        sheet_metal_start: { fixed_face: face, k_factor: 0.44 },
      },
    ],
  }
}

interface Built {
  parts: Record<string, PartResult>
  sheets: NonNullable<ReturnType<SharedHarness['run']>['sheets']>
}

function buildU(width = 40): { h: SharedHarness; built: Built; face: string } {
  const h = new SharedHarness(oc!)
  const face = fixedFaceQuery(oc!, lDoc(width))
  const response = h.run(tracked(lDoc(width), face))
  if (response.sheets?.body_ex1 === undefined) throw new Error(`L convert failed: ${JSON.stringify(response.result['sm1'])} sheets=${JSON.stringify(Object.keys(response.sheets ?? {}))}`)
  return { h, built: { parts: response.bodies as Record<string, PartResult>, sheets: response.sheets }, face }
}

function run(selector: unknown, built: Built) {
  return selectByPredicate(validateSelector(selector), built.parts, built.sheets)
}

/** The role row a returned item really names, read through the render-order
 *  UUIDs rather than the sheet's canonical lists. */
function roleOf(built: Built, item: { kind: string; index: number }) {
  const part = built.parts.body_ex1 as unknown as {
    edge_uuids?: (string | null)[]
    mesh?: { face_uuids?: (string | null)[] }
  }
  const uuid = item.kind === 'edge'
    ? part.edge_uuids?.[item.index] ?? null
    : part.mesh?.face_uuids?.[item.index] ?? null
  return built.sheets.body_ex1.roles.edge_roles.find((entry) => entry.edge === uuid)
}

describe.skipIf(!ready)('the select sheet predicate', () => {
  it('returns the fixed panel outline edges only', () => {
    const { built } = buildU()
    const result = run({
      kind: 'edge',
      from: 'body_ex1',
      where: { sheet: { role: 'outline_a', panel: 'fixed' } },
    }, built)
    expect(result.queries.length).toBeGreaterThan(0)
    const fixed = built.sheets.body_ex1.model!.fixed_panel
    // The renderer's own order is what a candidate index names: the mesh/edge
    // arrays carry the render-order UUIDs, and the sheet role tables are keyed
    // by UUID. Reading the canonical sheet list by a render index would pair an
    // edge with a different edge's role.
    const runtime = built.parts.body_ex1 as unknown as { edge_uuids?: (string | null)[] }
    // Every returned edge is a real outline_a row of that panel.
    for (const item of result.items) {
      const uuid = runtime.edge_uuids?.[item.index] ?? null
      const row = built.sheets.body_ex1.roles.edge_roles.find((entry) => entry.edge === uuid)
      expect(row?.role).toBe('outline_a')
      expect(row?.panel).toBe(fixed)
    }
  }, 240_000)

  it('accepts the fixed panel by a face query as well as by name', () => {
    const { built } = buildU()
    const skin = run({ kind: 'face', where: { sheet: { role: 'a_skin', panel: 'fixed' } } }, built)
    expect(skin.queries.length).toBeGreaterThan(0)
    const byName = run({ kind: 'edge', where: { sheet: { role: 'outline_a', panel: 'fixed' } } }, built)
    const byQuery = run({ kind: 'edge', where: { sheet: { role: 'outline_a', panel: skin.queries[0] } } }, built)
    expect(byQuery.queries).toEqual(byName.queries)
  }, 240_000)

  it('returns the bend lines as tangent edges', () => {
    const { built } = buildU()
    expect(built.sheets.body_ex1.model!.bends).toHaveLength(1)
    const result = run({ kind: 'edge', where: { sheet: { role: 'tangent' } } }, built)
    expect(result.queries.length).toBeGreaterThan(0)
    for (const item of result.items) expect(roleOf(built, item)?.role).toBe('tangent')
  }, 240_000)

  it('composes an and with a geometry clause', () => {
    const { built } = buildU()
    const result = run({
      kind: 'edge',
      where: { and: [{ type: 'line' }, { sheet: { role: 'outline_a' } }] },
    }, built)
    expect(result.queries.length).toBeGreaterThan(0)
  }, 240_000)

  it('finds a hole edge by hole_a', () => {
    const h = new SharedHarness(oc!)
    const base = {
      features: [
        ...(PLATE_DOC().features as Dict[]),
        {
          id: 'plc', kind: 'plane', label: 'Outside',
          definition: { mode: 'offset', plane: '@builtin_plane_front', offset: -10 },
        },
        {
          id: 'skh', kind: 'sketch', label: 'Hole site', plane: '@plc',
          entities: [{ id: 'p', kind: 'point' }], initial: { p: [20, 20] },
          constraints: [{ id: 'fp', kind: 'fixed', target: { entity: 'p' } }],
        },
        {
          id: 'h1', kind: 'hole', label: 'Hole',
          hole: { sketch: '@skh', diameter: 4, depth_mode: 'through_all', direction: 'normal' },
        },
      ],
    }
    const face = flatFaceQuery(oc!, PLATE_DOC())
    const response = h.run(tracked(base, face))
    const built = { parts: response.bodies as Record<string, PartResult>, sheets: response.sheets! }
    expect(built.sheets.body_ex1.flat!.holes.length).toBeGreaterThan(0)
    const result = run({ kind: 'edge', where: { sheet: { role: 'hole_a' } } }, built)
    expect(result.queries.length).toBeGreaterThan(0)
    for (const item of result.items) expect(roleOf(built, item)?.role).toBe('hole_a')
  }, 240_000)

  it('matches no vertex under a sheet role', () => {
    const { built } = buildU()
    expect(() => run({ kind: 'vertex', where: { sheet: { role: 'a_skin' } } }, built))
      .toThrow(/matched no vertices/)
  }, 240_000)

  it('refuses an unknown role by name', () => {
    expect(() => validateSelector({ kind: 'face', where: { sheet: { role: 'skin' } } }))
      .toThrow(/role must be one of/)
  })

  it('refuses an untracked body with the hint', () => {
    const h = new SharedHarness(oc!)
    const response = h.run(lDoc())
    expect(() => selectByPredicate(
      validateSelector({ kind: 'face', from: 'body_ex1', where: { sheet: { role: 'a_skin' } } }),
      response.bodies as Record<string, PartResult>,
      response.sheets,
    )).toThrow(/not a sheet; convert it or use measure flat/)
  }, 240_000)

  it('keeps the returned queries stable across a rebuild after an upstream change', () => {
    const first = buildU(40)
    const queriesA = run({
      kind: 'edge', where: { sheet: { role: 'outline_a', panel: 'fixed' } },
    }, first.built).queries
    const second = buildU(50)
    const queriesB = run({
      kind: 'edge', where: { sheet: { role: 'outline_a', panel: 'fixed' } },
    }, second.built).queries
    expect(queriesB).toEqual(queriesA)
  }, 240_000)
})
