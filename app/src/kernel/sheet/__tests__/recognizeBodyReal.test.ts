// @vitest-environment node
//
// The fixture table end to end: build the body, extract its facts, run the Rust
// recognizer through the WASM facade and compare the outcome with the plan's
// table. UUIDs in the TS model must come from the body, never an index.

import { describe, expect, it } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { recognizeSheet, setSheetCodesBytes, setSheetRecognizeBytes } from '@/kernel/sheet/sheetCore'
import { loadSheetCodes, loadSheetRecognize } from '@/wasm-kernel/loadSheet'
import { recognizeBody, sheetFactsOf } from '@/kernel/sheet/recognizeBody'
import { SHEET_FIXTURES } from '@/kernel/sheet/__fixtures__/sheetParts'
import { bodyOf, buildFixture } from '@/kernel/sheet/__fixtures__/harness'

const oc = occInstalled() ? await loadOcc() : null
if (oc) {
  loadSolver()
  setSheetRecognizeBytes(loadSheetRecognize())
  setSheetCodesBytes(loadSheetCodes())
}

const DEG = 180 / Math.PI

describe.skipIf(!oc)('sheet recognition over the fixture table (real OCC + WASM)', () => {
  for (const fixture of SHEET_FIXTURES.filter(f => f.status === 'ready')) {
    it(`${fixture.name}: the expected outcome`, () => {
      const scope = new DisposeScope()
      try {
        const built = buildFixture(oc!, scope, fixture)
        const result = recognizeBody(oc!, scope, bodyOf(built), built.seed)
        const expected = fixture.expected
        if (!expected.ok) {
          expect(result.ok, `${fixture.name} expected refusal ${expected.code}`).toBe(false)
          if (!result.ok) expect(result.refusal.code).toBe(expected.code)
          if (!result.ok && fixture.name === 'thicknessEntered') {
            expect(result.refusal.measured).toBeCloseTo(2, 9)
            expect(result.refusal.expected).toBeCloseTo(1.5, 9)
          }
          return
        }
        if (!result.ok) throw new Error(`${fixture.name} refused: ${JSON.stringify(result.refusal)}`)
        expect(result.model.panels).toHaveLength(expected.panels)
        expect(result.model.bends).toHaveLength(expected.bends)
        if (expected.angles !== undefined) {
          const angles = result.model.bends.map(b => b.bend_angle * DEG)
          expect(angles).toHaveLength(expected.angles.length)
          angles.forEach((a, i) => expect(a).toBeCloseTo(expected.angles![i], 6))
        }
        if (expected.radii !== undefined) {
          const radii = result.model.bends.map(b => b.inner_radius)
          radii.forEach((r, i) => expect(r).toBeCloseTo(expected.radii![i], 9))
        }
        if (expected.directions !== undefined) {
          const dirs = result.model.bends.map(b => b.direction)
          expect(dirs).toEqual(expected.directions)
        }
        if (expected.area !== undefined) {
          expect(Math.abs(result.flat.area - expected.area) / expected.area).toBeLessThan(1e-6)
        }
        if (expected.length !== undefined) {
          const width = result.flat.bbox[1][0] - result.flat.bbox[0][0]
          expect(width).toBeGreaterThan(0)
          // The area is the exact length times the sheet width.
          expect(Math.abs(result.flat.area / fixture.width - expected.length)).toBeLessThan(1e-4)
        }
        for (const note of expected.notes ?? []) {
          expect(result.notes.map(n => n.code)).toContain(note)
        }
        // Every face and edge the model names must be one of the body's.
        const faceSet = new Set(built.faceUuids.filter((u): u is string => u !== null))
        const edgeSet = new Set(built.edgeUuids.filter((u): u is string => u !== null))
        for (const panel of result.model.panels) {
          for (const u of panel.a_faces) if (u !== null) expect(faceSet.has(u)).toBe(true)
          for (const u of panel.b_faces) if (u !== null) expect(faceSet.has(u)).toBe(true)
        }
        for (const bend of result.model.bends) {
          for (const u of bend.inner_faces) if (u !== null) expect(faceSet.has(u)).toBe(true)
          for (const u of bend.outer_faces) if (u !== null) expect(faceSet.has(u)).toBe(true)
        }
        for (const row of result.roles.face_roles) if (row.face !== null) expect(faceSet.has(row.face)).toBe(true)
        for (const row of result.roles.edge_roles) if (row.edge !== null) expect(edgeSet.has(row.edge)).toBe(true)
      } finally {
        scope.dispose()
      }
    }, 120_000)
  }

  it('every face of the U has exactly one role and every outline edge is an A or B outline', () => {
    const fixture = SHEET_FIXTURES.find(f => f.name === 'u')!
    const scope = new DisposeScope()
    try {
      const built = buildFixture(oc!, scope, fixture)
      const result = recognizeBody(oc!, scope, bodyOf(built), built.seed)
      if (!result.ok) throw new Error(JSON.stringify(result.refusal))
      expect(result.roles.face_roles).toHaveLength(built.faceUuids.length)
      const seen = new Set<string | null>()
      for (const row of result.roles.face_roles) {
        expect(seen.has(row.face)).toBe(false)
        seen.add(row.face)
        if (row.role === 'a_skin' && row.panel !== null) {
          expect(result.model.panels[row.panel].a_faces).toContain(row.face)
        }
        if (row.role === 'b_skin' && row.panel !== null) {
          expect(result.model.panels[row.panel].b_faces).toContain(row.face)
        }
      }
      const aSkins = result.roles.face_roles.filter(r => r.role === 'a_skin')
      expect(aSkins.length).toBeGreaterThan(0)
      const edgeRoles = result.roles.edge_roles
      expect(edgeRoles).toHaveLength(built.edgeUuids.length)
      const multiset = edgeRoles.map(r => r.role).sort()
      expect(multiset.filter(r => r === 'outline_a').length).toBeGreaterThan(0)
      expect(multiset.filter(r => r === 'outline_b').length).toBeGreaterThan(0)
      expect(multiset.filter(r => r === 'tangent').length).toBeGreaterThan(0)
      // Every edge gets exactly one role, so the multiset accounts for all of
      // them and no role falls outside the vocabulary.
      expect(multiset).toHaveLength(built.edgeUuids.length)
      for (const role of multiset) {
        expect(['outline_a', 'outline_b', 'tangent', 'thickness', 'hole_a', 'hole_b']).toContain(role)
      }
      for (const row of edgeRoles) {
        if (row.role === 'outline_a' || row.role === 'outline_b') {
          expect(row.panel !== null || row.bend !== null, JSON.stringify(row)).toBe(true)
        }
      }
    } finally {
      scope.dispose()
    }
  }, 120_000)

  it('the recognizer refuses a body with no fixed face query and a stale fixed face', () => {
    const fixture = SHEET_FIXTURES.find(f => f.name === 'plate')!
    const scope = new DisposeScope()
    try {
      const built = buildFixture(oc!, scope, fixture)
      const facts = sheetFactsOf(oc!, scope, bodyOf(built), built.seed)
      const none = recognizeSheet({ ...facts, seed: { ...facts.seed, fixed_face: null } })
      expect(none.ok).toBe(false)
      if (!none.ok) expect(none.refusal.code).toBe('fixed_face_not_found')
      const stale = recognizeSheet({ ...facts, seed: { ...facts.seed, fixed_face: 'u_nope' } })
      expect(stale.ok).toBe(false)
      if (!stale.ok) expect(stale.refusal.code).toBe('fixed_face_not_found')
    } finally {
      scope.dispose()
    }
  }, 120_000)
})
