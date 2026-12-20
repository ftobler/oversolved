// @vitest-environment node
//
// The one-answer law across the edit solve for a sheet edge flange: a flange
// row that builds with a recognition note carries the same warning mark when
// its editor is open, after the rollback truncates the tail and the clean
// prefix replays the flange checkpoint.

import { describe, it, expect } from 'vitest'
import type { PartResult } from '@/types/cad'
import type { BuildResponse } from '@/kernel/builderTypes'
import type { SheetResult } from '@/kernel/sheet/sheetState'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { SharedHarness } from '@/kernel/occ/sharedHarness'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { selectByPredicate, type Predicate } from '@/kernel/select'
import { featureFailure } from '@/utils/core/featureFailure'
import { PLATE_DOC, flatFaceQuery, type Dict } from '@/kernel/sheet/__fixtures__/trackedParts'

const installed = occInstalled()
const oc = installed ? await loadOcc() : null
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc !== null && solveBytes !== null

const START = (face: string): Dict => ({
  id: 'sm1', kind: 'sheet_metal_start', label: 'Convert',
  sheet_metal_start: { fixed_face: face, k_factor: 0.44, default_radius: 2 },
})

const OUTSIDE: Dict = {
  id: 'plc', kind: 'plane', label: 'Outside',
  definition: { mode: 'offset', plane: '@builtin_plane_front', offset: -10 },
}

const HOLE_SKETCH: Dict = {
  id: 'skh', kind: 'sketch', label: 'Hole site', plane: '@plc',
  entities: [{ id: 'p', kind: 'point' }],
  initial: { p: [20, 20] },
  constraints: [{ id: 'fp', kind: 'fixed', target: { entity: 'p' } }],
}

const COUNTERSUNK_HOLE: Dict = {
  id: 'h1', kind: 'hole', label: 'Hole',
  hole: {
    sketch: '@skh', diameter: 4, depth_mode: 'through_all', direction: 'normal',
    style: 'countersink', cb_diameter: 8, cs_angle: 90,
  },
}

function flange(id: string, edges: string[], length = 20): Dict {
  return {
    id, kind: 'sheet_edge_flange', label: 'Edge flange',
    sheet_edge_flange: {
      edges, length, length_ref: 'outer', angle: 90, direction: 'up',
    },
  }
}

/** One outline edge query, through the same selector an MCP caller uses. */
function outlineEdgeQuery(doc: Dict, where: Predicate): string {
  const h = new SharedHarness(oc!)
  const response = h.run(doc)
  const parts = response.bodies as unknown as Record<string, PartResult>
  const sheets = response.sheets as unknown as Record<string, SheetResult>
  const selection = selectByPredicate(
    { kind: 'edge', where: { and: [{ sheet: { role: 'outline_a', panel: 'fixed' } }, where] } },
    parts,
    sheets,
  )
  h.table.disposeAll()
  if (selection.queries.length === 0) throw new Error('the selector named no outline edge')
  return selection.queries[0]
}

interface FlangeFixture {
  doc: { features: Dict[] }
  fl1Index: number
}

let cachedFixture: FlangeFixture | null = null

/** A sheet with a countersunk hole before the flange, so the flange's own
 *  recognition carries the countersink note, and a second flange behind it. */
function flangeFixture(): FlangeFixture {
  if (cachedFixture !== null) return cachedFixture
  const base = PLATE_DOC()
  const start = START(flatFaceQuery(oc!, base))
  const trackedBase = { features: [...(base.features as Dict[]), start] }
  const xEdge = outlineEdgeQuery(trackedBase, { extreme: { axis: [1, 0, 0], side: 'max' } })
  const zEdge = outlineEdgeQuery(trackedBase, { extreme: { axis: [0, 1, 0], side: 'max' } })
  const features: Dict[] = [
    ...(base.features as Dict[]),
    start,
    OUTSIDE,
    HOLE_SKETCH,
    COUNTERSUNK_HOLE,
    flange('fl1', [xEdge]),
    flange('fl2', [zEdge]),
  ]
  cachedFixture = { doc: { features }, fl1Index: features.findIndex(f => f.id === 'fl1') }
  return cachedFixture
}

function markOf(response: BuildResponse, id = 'fl1') {
  return featureFailure(
    id,
    response.result as Record<string, unknown>,
    response.bodies as Record<string, { mesh_error?: string }>,
  )
}

describe.skipIf(!ready)('the edge flange edit solve keeps the row mark', () => {
  it('keeps the note through rollback and clean-prefix replay when a second flange follows', () => {
    const { doc, fl1Index } = flangeFixture()
    const h = new SharedHarness(oc!)
    try {
      const closed = h.run(doc)
      const row = h.res(closed, 'fl1')
      expect(row, JSON.stringify(row)).toMatchObject({ status: 'ok' })
      expect(String(row.sheet_note)).toContain('countersink')
      const closedMark = markOf(closed)
      expect(closedMark).toEqual({
        failed: false,
        level: 'warning',
        message: row.sheet_note,
      })

      const edit = h.run(doc, {
        prevState: closed._build_state,
        pickBoundary: fl1Index,
        rollbackPosition: fl1Index + 1,
      })
      expect(h.lastSolved).toEqual([])
      expect(markOf(edit)).toEqual(closedMark)

      const changed = structuredClone(doc)
      ;((changed.features as Dict[])[fl1Index].sheet_edge_flange as Dict).length = 25
      const rebuilt = h.run(changed, {
        prevState: closed._build_state,
        pickBoundary: fl1Index,
        rollbackPosition: fl1Index + 1,
      })
      expect(h.lastSolved).toEqual(['fl1'])
      expect(markOf(rebuilt)).toEqual(closedMark)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('keeps the note when an End behind the flange is rolled back', () => {
    const { doc, fl1Index } = flangeFixture()
    const withEnd = {
      features: [
        ...(doc.features as Dict[]),
        {
          id: 'end1', kind: 'sheet_metal_end', label: 'End',
          sheet_metal_end: { start: '@sm1', result: 'bent' },
        },
      ],
    }
    const h = new SharedHarness(oc!)
    try {
      const closed = h.run(withEnd)
      expect(h.res(closed, 'end1')).toMatchObject({ status: 'ok' })
      const closedMark = markOf(closed)
      expect(closedMark).toMatchObject({ failed: false, level: 'warning' })
      expect(String(closedMark.message)).toContain('countersink')

      const edit = h.run(withEnd, {
        prevState: closed._build_state,
        pickBoundary: fl1Index,
        rollbackPosition: fl1Index + 1,
      })
      expect(h.lastSolved).toEqual([])
      expect(markOf(edit)).toEqual(closedMark)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)
})
