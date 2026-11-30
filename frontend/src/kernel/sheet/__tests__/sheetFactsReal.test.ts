// @vitest-environment node
//
// The fact harvest: every ready fixture's facts JSON is written once and then
// compared. A fact or geometry change fails until the JSON is regenerated, the
// same ratchet discipline as the action matrix. Regenerate with:
//
//   SHEET_FIXTURES_WRITE=1 npx vitest run src/kernel/sheet/__tests__/sheetFactsReal.test.ts
//
// The Rust suite reads the same files from `sheet-core/tests/fixtures`.

import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { setSheetRecognizeBytes, setSheetCodesBytes } from '@/kernel/sheet/sheetCore'
import { loadSheetCodes, loadSheetRecognize } from '@/wasm-kernel/loadSheet'
import { canonicalEdges, canonicalFaces } from '@/kernel/occ/partNames'
import { sheetFactsOf } from '@/kernel/sheet/recognizeBody'
import { SHEET_FIXTURES } from '@/kernel/sheet/__fixtures__/sheetParts'
import { bodyOf, buildFixture } from '@/kernel/sheet/__fixtures__/harness'

const oc = occInstalled() ? await loadOcc() : null
if (oc) {
  loadSolver()
  setSheetRecognizeBytes(loadSheetRecognize())
  setSheetCodesBytes(loadSheetCodes())
}

const FIXTURE_DIR = join(__dirname, '../../../../../sheet-core/tests/fixtures')
const WRITE = process.env.SHEET_FIXTURES_WRITE === '1'

describe.skipIf(!oc)('sheet fact harvest (real OCC)', () => {
  for (const fixture of SHEET_FIXTURES.filter(f => f.status === 'ready')) {
    it(`${fixture.name}: canonical facts match the checked-in JSON`, () => {
      const scope = new DisposeScope()
      try {
        const built = buildFixture(oc!, scope, fixture)
        const facts = sheetFactsOf(oc!, scope, bodyOf(built), built.seed)
        const canonical = canonicalEdges(oc!, scope, built.shape)
        expect(facts.faces).toHaveLength(canonicalFaces(oc!, scope, built.shape).length)
        expect(facts.edges).toHaveLength(canonical.length)
        expect(facts.uuids).toHaveLength(facts.faces.length)
        expect(facts.edge_uuids).toHaveLength(facts.edges.length)
        const C = oc!.GeomAbs_CurveType
        facts.edges.forEach((edge, i) => {
          const adaptor = scope.track(new oc!.BRepAdaptor_Curve_2(canonical[i]))
          const kind = adaptor.GetType().value
          if (kind === C.GeomAbs_Line.value) expect(edge.curve.kind, `${fixture.name} edge ${i}`).toBe('line')
          else if (kind === C.GeomAbs_Circle.value) expect(edge.curve.kind, `${fixture.name} edge ${i}`).toBe('circle')
          else expect(edge.curve.kind, `${fixture.name} edge ${i}`).toBe('sampled')
        })
        const json = `${JSON.stringify({ ...facts, volume: built.volume }, null, 2)}\n`
        const path = join(FIXTURE_DIR, `${fixture.name}.facts.json`)
        if (WRITE) {
          mkdirSync(dirname(path), { recursive: true })
          writeFileSync(path, json)
          return
        }
        if (!existsSync(path)) {
          throw new Error(`missing ${path}; regenerate with SHEET_FIXTURES_WRITE=1`)
        }
        expect(json).toBe(readFileSync(path, 'utf8'))
      } finally {
        scope.dispose()
      }
    }, 120_000)
  }
})
