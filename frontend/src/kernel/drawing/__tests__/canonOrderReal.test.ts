// @vitest-environment node
//
// The helper numbers a segment's source in the ORIGINAL shape's
// `TopExp::MapShapes` explorer order. `sourceTables.ts` maps that to the body's
// render row through the same walks naming uses; this test pins the pin: the
// canonical edge `i` a projection names must be the edge whose geometry the
// body publishes at the mapped render index, and the same for faces.
//
// Six generated fixtures plus ten corpus documents. A mismatch is a bug in
// `sourceTables.ts`, never a reason to index by position.

import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DisposeScope } from '../../occ/disposeScope'
import { setSketchSolver, resetSketchSolver } from '../../features/sketch'
import { SharedHarness } from '../../occ/sharedHarness'
import { canonicalEdges, canonicalFaces } from '../../occ/partNames'
import { readSolidEdges } from '../../occ/primitives'
import type { OccShape } from '../../occ/occTypes'
import type { PartResult } from '../../../types/cad'
import { stableJson } from '../../builderHash'
import { sourceTableForBody } from '../sourceTables'
import { fixtureSpecs, installProjectionKernel, oc, solveBytes } from './projectTestUtils'

const CORPUS = fileURLToPath(new URL('../../../wasm-kernel/regression-baseline.json', import.meta.url))
const CORPUS_LABELS = [
  'box_extrude_5x5x5',
  'box_with_cut_10x10',
  'two_bodies_new_operation',
  'revolve_360deg',
  'box_with_hole',
  'box_with_fillet',
  'box_with_chamfer',
  'boolean_union',
  'chain_extrude_cut',
  'circular_array_3copies',
]

interface StoreEntry {
  id: string
  shape: unknown
}

describe.skipIf(!oc || !solveBytes)('canonical source order (real OCC)', () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
    installProjectionKernel()
  })

  function checkSpec(spec: Record<string, unknown>, label: string): void {
    const response = h.run(spec)
    const state = response._build_state
    const last = state.feature_order[state.feature_order.length - 1]
    const store = (state.checkpoints[last]?.body_store_snapshot ?? {}) as Record<string, StoreEntry>
    const bodies = response.bodies as Record<string, PartResult>
    for (const [bodyId, body] of Object.entries(store)) {
      if (body.shape == null) continue
      const part = bodies[bodyId]
      if (part === undefined || part.mesh?.face_queries === undefined) continue
      const solid = h.table.get<OccShape>(body.shape as never)
      const scope = new DisposeScope()
      try {
        const table = sourceTableForBody(oc!, scope, solid, { ...part, id: bodyId }, 0)

        const rows = readSolidEdges(oc!, scope, solid)
        const rowByCanon = new Map(rows.map((row) => [row.canon, row]))
        const canonEdges = canonicalEdges(oc!, scope, solid)
        expect(table.edgeByCanon.length).toBe(canonEdges.length)
        for (let canon = 0; canon < table.edgeByCanon.length; canon++) {
          const render = table.edgeByCanon[canon]
          const row = rowByCanon.get(canon)
          if (row === undefined) {
            expect(render, `${label}/${bodyId}: degenerated edge ${canon} must map to no row`).toBe(-1)
            continue
          }
          expect(render, `${label}/${bodyId}: canonical edge ${canon} has no render row`).toBeGreaterThanOrEqual(0)
          expect(stableJson(part.edges?.[render]), `${label}/${bodyId}: canonical edge ${canon}`)
            .toBe(stableJson(row.ed))
        }

        const faceCanons = canonicalFaces(oc!, scope, solid)
        expect(table.faceByCanon.length).toBe(faceCanons.length)
        for (let canon = 0; canon < table.faceByCanon.length; canon++) {
          const render = table.faceByCanon[canon]
          expect(render, `${label}/${bodyId}: canonical face ${canon} has no render row`).toBeGreaterThanOrEqual(0)
          const fact = table.faceFacts[canon]
          const face = part.mesh?.face_data?.[render]
          if (face === undefined) throw new Error(`${label}/${bodyId}: face ${canon} has no face_data row`)
          expect(face.surface_type, `${label}/${bodyId}: canonical face ${canon} type`).toBe(fact.surfaceType)
          for (let k = 0; k < 3; k++) {
            expect(face.centroid[k], `${label}/${bodyId}: canonical face ${canon} centroid[${k}]`)
              .toBeCloseTo(fact.centroid[k], 9)
          }
        }
      } finally {
        scope.dispose()
      }
    }
  }

  it('maps every canonical edge and face of the six fixtures', async () => {
    const specs = await fixtureSpecs()
    for (const [name, { spec }] of Object.entries(specs)) checkSpec(spec, name)
  }, 600_000)

  it('maps every canonical edge and face of ten corpus documents', () => {
    const entries = JSON.parse(readFileSync(CORPUS, 'utf8')) as { label: string; spec: Record<string, unknown> }[]
    const byLabel = new Map(entries.map((entry) => [entry.label, entry.spec]))
    for (const label of CORPUS_LABELS) {
      const spec = byLabel.get(label)
      expect(spec, `corpus has ${label}`).toBeDefined()
      checkSpec(spec!, label)
    }
  }, 600_000)
})
