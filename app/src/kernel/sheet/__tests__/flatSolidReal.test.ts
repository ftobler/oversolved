// @vitest-environment node
//
// The flat 3D body against the real kernel: the L and U fixtures must tile the
// flat pattern exactly (volume = area x t), keep one top face per panel and per
// bend strip, name every flat face after a folded face by construction, occupy
// the flat's bounding box, and leave the fixed panel in its original plane.
// The dimple fixture adds a form footprint as an imprinted edge loop.

import { describe, expect, it } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import type { OccShape } from '@/kernel/occ/occTypes'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadSheetCodes, loadSheetRecognize } from '@/wasm-kernel/loadSheet'
import { setSheetCodesBytes, setSheetRecognizeBytes } from '@/kernel/sheet/sheetCore'
import { recognizeBody } from '@/kernel/sheet/recognizeBody'
import { buildFlatSolid } from '@/kernel/sheet/flatSolid'
import { buildFlatMesh } from '@/kernel/sheet/flatMesh'
import type { RecognizedSheetState } from '@/kernel/sheet/sheetState'
import type { FlatPattern, SheetModelByUuid, Vec3 } from '@/kernel/sheet/sheetTypes'
import { SHEET_FIXTURES } from '@/kernel/sheet/__fixtures__/sheetParts'
import { bodyOf, buildFixture, type BuiltFixture } from '@/kernel/sheet/__fixtures__/harness'
import { canonicalEdges, canonicalFaces } from '@/kernel/occ/partNames'
import { edgeToGeom, faceCentroid, faceNormal, faceSurfaceType, shapeBndBox } from '@/kernel/occ/primitives'
import { volumeOfDefault } from '@/kernel/occ/volume'

const oc = occInstalled() ? await loadOcc() : null
if (oc) {
  loadSolver()
  setSheetRecognizeBytes(loadSheetRecognize())
  setSheetCodesBytes(loadSheetCodes())
}

interface Recognized {
  built: BuiltFixture
  shape: OccShape
  state: RecognizedSheetState
}

function recognized(fixtureName: string): Recognized {
  const fixture = SHEET_FIXTURES.find(f => f.name === fixtureName)!
  const scope = new DisposeScope()
  // Recognition and the flat build share one scope: the returned state carries
  // no OCC handles, but the folded shape must stay alive for incidence.
  const built = buildFixture(oc!, scope, fixture)
  const result = recognizeBody(oc!, scope, bodyOf(built), built.seed)
  if (!result.ok) throw new Error(`${fixtureName} refused: ${JSON.stringify(result.refusal)}`)
  const state: RecognizedSheetState = {
    start: 'sm1',
    seed: { ...built.seed, previous: { panels: [], bends: [] } },
    model: result.model as SheetModelByUuid,
    flat: result.flat as FlatPattern,
    notes: result.notes,
    roles: result.roles,
    face_uuids: result.face_uuids,
    edge_uuids: result.edge_uuids,
  }
  return { built, shape: built.shape, state }
}

/** Top faces of the flat solid: planar, facing along the fixed panel's A normal. */
function topFaces(scope: DisposeScope, shape: OccShape, normal: Vec3): number {
  return canonicalFaces(oc!, scope, shape).filter((face) => {
    const n = faceNormal(oc!, scope, face)
    return n[0] * normal[0] + n[1] * normal[1] + n[2] * normal[2] > 0.999
  }).length
}

function flatPaths(flat: ReturnType<typeof buildFlatSolid>): void {
  expect(flat.facePath).toHaveLength(flat.faceSource.length)
  expect(flat.facePath.every((path) => path !== '')).toBe(true)
  expect(new Set(flat.facePath).size).toBe(flat.facePath.length)
  expect(flat.faceSource.every((source) => source !== '')).toBe(true)
}

function planeNormal(state: RecognizedSheetState): Vec3 {
  const r = state.flat.fixed_frame.rot
  return [r[6], r[7], r[8]]
}

function flatOrigin(state: RecognizedSheetState): Vec3 {
  const r = state.flat.fixed_frame.rot
  const t = state.flat.fixed_frame.trans
  return [
    -(r[0] * t[0] + r[3] * t[1] + r[6] * t[2]),
    -(r[1] * t[0] + r[4] * t[1] + r[7] * t[2]),
    -(r[2] * t[0] + r[5] * t[1] + r[8] * t[2]),
  ]
}

function planeOffset(state: RecognizedSheetState, p: Vec3): number {
  const n = planeNormal(state)
  return p[0] * n[0] + p[1] * n[1] + p[2] * n[2]
}

describe.skipIf(!oc)('the flat solid (real OCC + WASM recognition)', () => {
  for (const name of ['l90', 'u']) {
    it(`${name}: tiles the flat pattern and keeps one top face per element`, () => {
      const scope = new DisposeScope()
      try {
        const { built, state, shape } = recognized(name)
        const flat = buildFlatSolid(oc!, scope, { sheet: state, foldedShape: shape })
        expect(volumeOfDefault(oc!, scope, flat.shape)).toBeCloseTo(
          state.flat.area * state.model.thickness, 6,
        )
        expect(topFaces(scope, flat.shape, planeNormal(state))).toBe(
          state.model.panels.length + state.model.bends.length,
        )

        // Caps are oriented: each panel's A skin is the top of its piece and its
        // B skin the bottom, not the two swapped. A swap would still tile the
        // volume and pass the UUID-membership check below.
        const plane = planeOffset(state, flatOrigin(state))
        for (const panel of state.model.panels) {
          const caps: [string | null, number][] = [
            [panel.a_faces.find(uuid => uuid !== null) ?? null, 0],
            [panel.b_faces.find(uuid => uuid !== null) ?? null, -state.model.thickness],
          ]
          for (const [uuid, depth] of caps) {
            if (uuid === null) continue
            const at = flat.faceSource.indexOf(uuid)
            expect(at, `${uuid} is a cap of a flat piece`).toBeGreaterThanOrEqual(0)
            const centroid = faceCentroid(oc!, scope, canonicalFaces(oc!, scope, flat.shape)[at])
            expect(planeOffset(state, centroid) - plane).toBeCloseTo(depth, 6)
          }
        }

        const known = new Set(built.faceUuids.filter((uuid): uuid is string => uuid !== null))
        expect(flat.faceSource).toHaveLength(canonicalFaces(oc!, scope, flat.shape).length)
        for (const source of flat.faceSource) {
          if (source !== '') expect(known.has(source), source).toBe(true)
        }
        // Every flat face also carries a stable symbolic role path, unique per
        // face, so an End can name the faces whose folded UUID is empty or shared
        // by a split piece without ever using a canonical index.
        expect(flat.facePath).toHaveLength(flat.faceSource.length)
        expect(flat.facePath.every((path) => path !== '')).toBe(true)
        expect(new Set(flat.facePath).size).toBe(flat.facePath.length)
        expect(flat.faceSource.filter((source) => source !== '').length).toBeGreaterThan(0)
        expect(flat.faceSource.some((source) => source === '')).toBe(false)

        // The solid's own box equals the flat's 2D box mapped through the fixed
        // frame and extruded by the thickness along -A.
        const [u0, v0] = state.flat.bbox[0]
        const [u1, v1] = state.flat.bbox[1]
        const t = state.model.thickness
        const r = state.flat.fixed_frame.rot
        const origin = flatOrigin(state)
        const mapped: Vec3[] = []
        for (const u of [u0, u1]) {
          for (const v of [v0, v1]) {
            for (const depth of [0, -t]) {
              mapped.push([
                r[0] * u + r[3] * v + r[6] * depth + origin[0],
                r[1] * u + r[4] * v + r[7] * depth + origin[1],
                r[2] * u + r[5] * v + r[8] * depth + origin[2],
              ])
            }
          }
        }
        const box = shapeBndBox(oc!, scope, flat.shape)
        for (let i = 0; i < 3; i++) {
          expect(box.min[i]).toBeCloseTo(Math.min(...mapped.map(p => p[i])), 5)
          expect(box.max[i]).toBeCloseTo(Math.max(...mapped.map(p => p[i])), 5)
        }
      } finally {
        scope.dispose()
      }
    }, 120_000)
  }

  // A holed panel and a panel split into two coplanar faces are the two loop
  // groupings the region walk must get right: a hole must be cut, a tiling face
  // must stay material. Both still tile the flat exactly.
  for (const name of ['l90Hole', 'coplanarPanels']) {
    it(`${name}: a hole or a coplanar split still tiles the flat pattern`, () => {
      const scope = new DisposeScope()
      try {
        const { state, shape } = recognized(name)
        const flat = buildFlatSolid(oc!, scope, { sheet: state, foldedShape: shape })
        expect(volumeOfDefault(oc!, scope, flat.shape)).toBeCloseTo(
          state.flat.area * state.model.thickness, 6,
        )
        flatPaths(flat)
        if (name === 'l90Hole') {
          // The hole wall keeps its folded UUID on the flat cylinder face,
          // not another wall's UUID swapped in by face-edge traversal order.
          const holeUuids = state.roles.face_roles
            .filter((row) => row.role === 'hole_wall' && row.face !== null)
            .map((row) => row.face as string)
          expect(holeUuids).toHaveLength(1)
          const faces = canonicalFaces(oc!, scope, flat.shape)
          const cylinders = faces
            .map((face, index) => ({ face, index }))
            .filter(({ face }) => faceSurfaceType(oc!, scope, face) === 'cylinderface')
          expect(cylinders).toHaveLength(1)
          expect(flat.faceSource[cylinders[0].index]).toBe(holeUuids[0])
        }
      } finally {
        scope.dispose()
      }
    }, 120_000)
  }

  it('the fixed panel stays put: its A face lies in the original plane', () => {
    const scope = new DisposeScope()
    try {
      const { built, state, shape } = recognized('l90')
      const flat = buildFlatSolid(oc!, scope, { sheet: state, foldedShape: shape })
      const fixedPanel = state.model.fixed_panel
      const fixedUuid = state.model.panels[fixedPanel].a_faces.find((uuid): uuid is string => uuid !== null)!
      const foldedIndex = built.faceUuids.findIndex(uuid => uuid === fixedUuid)
      expect(foldedIndex).toBeGreaterThanOrEqual(0)
      const foldedCentroid = faceCentroid(oc!, scope, canonicalFaces(oc!, scope, shape)[foldedIndex])
      const at = flat.faceSource.findIndex(source => source === fixedUuid)
      expect(at).toBeGreaterThanOrEqual(0)
      const flatCentroid = faceCentroid(oc!, scope, canonicalFaces(oc!, scope, flat.shape)[at])
      expect(planeOffset(state, flatCentroid)).toBeCloseTo(planeOffset(state, foldedCentroid), 6)
    } finally {
      scope.dispose()
    }
  }, 120_000)

  it('the dimple footprint is imprinted on the top face without changing the volume', () => {
    const scope = new DisposeScope()
    try {
      const { state, shape } = recognized('dimple')
      const flat = buildFlatSolid(oc!, scope, { sheet: state, foldedShape: shape })
      flatPaths(flat)
      expect(volumeOfDefault(oc!, scope, flat.shape)).toBeCloseTo(
        state.flat.area * state.model.thickness, 6,
      )
      const form = state.flat.forms[0]
      expect(form.footprint.length).toBeGreaterThan(0)
      const topPlane = planeOffset(state, flatOrigin(state))
      // One top-plane edge per footprint curve: the splitter imprinted the loop
      // as real edges rather than cutting a hole.
      const topEdges = canonicalEdges(oc!, scope, flat.shape)
        .map(edge => edgeToGeom(oc!, scope, edge).ed)
        .filter((ed) => {
          const point = ed.kind === 'line' ? ed.start : ed.kind === 'spline' ? ed.points[0] : null
          return point !== null && Math.abs(planeOffset(state, point) - topPlane) < 1e-6
        })
      expect(topEdges.length).toBeGreaterThanOrEqual(form.footprint.length)

      // The marker's cross rides the flat plane, whatever the fixed frame's
      // orientation: x is in-plane and y completes (x, y, n).
      const markers = buildFlatMesh(oc!, scope, flat, state, {}).formMarkers
      expect(markers).toHaveLength(1)
      const normal = planeNormal(state)
      const marker = markers[0]
      const dot = marker.xAxis[0] * normal[0] + marker.xAxis[1] * normal[1] + marker.xAxis[2] * normal[2]
      expect(dot).toBeCloseTo(0, 9)
      expect(marker.yAxis[0]).toBeCloseTo(normal[1] * marker.xAxis[2] - normal[2] * marker.xAxis[1], 9)
      expect(marker.yAxis[1]).toBeCloseTo(normal[2] * marker.xAxis[0] - normal[0] * marker.xAxis[2], 9)
      expect(marker.yAxis[2]).toBeCloseTo(normal[0] * marker.xAxis[1] - normal[1] * marker.xAxis[0], 9)
    } finally {
      scope.dispose()
    }
  }, 120_000)
})
