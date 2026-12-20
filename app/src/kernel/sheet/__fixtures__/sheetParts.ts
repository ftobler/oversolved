/**
 * The sheet metal fixture corpus: one builder per row of the phase-1 plan's
 * table. Every builder returns one body; the harness extracts its facts, writes
 * or compares the JSON and runs the Rust recognizer.
 *
 * The profile fixtures use `profiles.ts` (one bent strip, exact offsets), the
 * special ones build the shape directly with OCC. Each row's expected outcome
 * is the contract; a fact or geometry change fails until the fixture is
 * rewritten, like the action matrix.
 */

import type { DisposeScope } from '../../occ/disposeScope'
import type { OccModule, OccShape } from '../../occ/occTypes'
import { makeArcEdge, makeBoxAt, makeCone, makeCylinder, makeFaceFromWire, makeLineEdge, makePrism, makeWire } from '../../occ/primitives'
import type { NoteCode, RefusalCode } from '../sheetTypes'
import type { Piece } from './profiles'

function roundedRing(side: number, rc: number): Piece[] {
  const s = side
  return [
    { kind: 'line', a: [rc, 0], b: [s - rc, 0] },
    { kind: 'arc', c: [s - rc, rc], r: rc, a0: -Math.PI / 2, a1: 0, ccw: true },
    { kind: 'line', a: [s, rc], b: [s, s - rc] },
    { kind: 'arc', c: [s - rc, s - rc], r: rc, a0: 0, a1: Math.PI / 2, ccw: true },
    { kind: 'line', a: [s - rc, s], b: [rc, s] },
    { kind: 'arc', c: [rc, s - rc], r: rc, a0: Math.PI / 2, a1: Math.PI, ccw: true },
    { kind: 'line', a: [0, s - rc], b: [0, rc] },
    { kind: 'arc', c: [rc, rc], r: rc, a0: Math.PI, a1: (3 * Math.PI) / 2, ccw: true },
  ]
}

export function ringSolid(oc: OccModule, scope: DisposeScope, side: number, rc: number, t: number, width: number): OccShape {
  const outer = roundedRing(side, rc)
  const inner = offsetSide(outer, t)
  return extrude(oc, scope, ringFaceFromBoundaries(oc, scope, outer, inner), width)
}
import {
  bore,
  coneCutter,
  common,
  cut,
  extrude,
  filletPath,
  fuse,
  stripProfile,
  chamferEdge,
  offsetSide,
  edgeNear,
  filletEdge,
  hemSolid,
  makeSphereAt,
  ringFaceFromBoundaries,
} from './profiles'

export interface ExpectedOk {
  ok: true
  panels: number
  bends: number
  // Flat area, when the row pins one.
  area?: number
  // Outline length along the flat x, for the L rows.
  length?: number
  angles?: number[]
  radii?: number[]
  directions?: ('up' | 'down')[]
  notes?: NoteCode[]
  // The volume oracle: the solid's exact volume, from OCC.
  volume?: number
  // Analytic elements only, so the volume oracle may compare at K = 0.5.
  volumeOracle?: boolean
}

export interface ExpectedRefusal {
  ok: false
  code: RefusalCode
  face?: number
}

export type Expected = ExpectedOk | ExpectedRefusal

export interface SheetFixture {
  name: string
  width: number
  thickness: number
  // Override the default K (the oracle always uses 0.5).
  k?: number
  // An entered thickness, when the row tests the mismatch refusal.
  enteredThickness?: number
  // Which face kind the fixed face is, when the row is not a flat plate.
  fixedKind?: 'plane' | 'cylinder' | 'cone'
  // Force the production reshape pass that turns a ChFi3d BSpline strip into
  // an analytic cylinder, as the real pipeline does.
  canonicalize?: boolean
  // The fixed face nearest this point, for a body whose automatic pick is
  // ambiguous (a hem, a fused form).
  fixedAt?: [number, number, number]
  // A ready row is built and asserted; a pending row is documented but not
  // authored yet, so the corpus table still has its contract.
  status: 'ready' | 'pending'
  reason?: string
  build(oc: OccModule, scope: DisposeScope): OccShape
  expected: Expected
}

const rc = (t: number, r: number): number => r + t / 2

function strip(
  oc: OccModule,
  scope: DisposeScope,
  vertices: [number, number][],
  radii: number[],
  t: number,
  width: number,
): OccShape {
  const face = stripProfile(oc, scope, filletPath(vertices, radii), t)
  return extrude(oc, scope, face, width)
}

/** One partial flange tab over `[x0, x0 + width]` on the y = 0 edge of a
 *  40 x 20 x 2 plate, bent up 90 degrees with inner radius 2 and 26 mm flat. */
function partialFlangeTab(oc: OccModule, scope: DisposeScope, x0: number, width: number): OccShape {
  const flat = 26
  const at = (y: number, z: number): [number, number, number] => [x0, y, z]
  const arc = (radius: number, a0: number, a1: number) =>
    makeArcEdge(oc, scope, [x0, 0, 4], [1, 0, 0], [0, 1, 0], radius, a0, a1)
  const edges = [
    makeLineEdge(oc, scope, at(0, 0), at(0, 2)),
    arc(2, Math.PI, (3 * Math.PI) / 2),
    makeLineEdge(oc, scope, at(-2, 4), at(-2, 4 + flat)),
    makeLineEdge(oc, scope, at(-2, 4 + flat), at(-4, 4 + flat)),
    makeLineEdge(oc, scope, at(-4, 4 + flat), at(-4, 4)),
    arc(4, Math.PI, (3 * Math.PI) / 2),
  ]
  const wire = makeWire(oc, scope, edges, { requireClosed: true })
  const face = makeFaceFromWire(oc, scope, wire)
  return makePrism(oc, scope, face, [1, 0, 0], width)
}

export const SHEET_FIXTURES: SheetFixture[] = [
  {
    status: 'ready',
    name: 'plate',
    width: 60,
    thickness: 2,
    build: (oc, scope) => strip(oc, scope, [[0, 0], [100, 0]], [0, 0], 2, 60),
    expected: { ok: true, panels: 1, bends: 0, area: 6000, volume: 12000, volumeOracle: true },
  },
  {
    status: 'ready',
    name: 'l90',
    width: 40,
    thickness: 2,
    build: (oc, scope) => strip(oc, scope, [[0, 0], [49, 0], [49, 29]], [0, rc(2, 2), 0], 2, 40),
    expected: {
      ok: true,
      panels: 2,
      bends: 1,
      area: 76.5239 * 40,
      length: 76.5239,
      angles: [90],
      radii: [2],
      directions: ['up'],
      volume: 76.5239 * 40 * 2,
      volumeOracle: true,
    },
  },
  {
    status: 'ready',
    name: 'u',
    width: 30,
    thickness: 2,
    build: (oc, scope) => strip(oc, scope, [[0, 30], [0, 0], [40, 0], [40, 30]], [0, rc(2, 2), rc(2, 2), 0], 2, 30),
    expected: { ok: true, panels: 3, bends: 2, directions: ['up', 'up'], angles: [90, 90], radii: [2, 2] },
  },
  {
    status: 'ready',
    name: 'z',
    width: 30,
    thickness: 2,
    build: (oc, scope) =>
      strip(oc, scope, [[0, 0], [40, 0], [40, 20], [70, 20]], [0, rc(2, 2), rc(2, 2), 0], 2, 30),
    expected: { ok: true, panels: 3, bends: 2, angles: [90, 90], radii: [2, 2] },
  },
  {
    status: 'ready',
    name: 'l60',
    width: 30,
    thickness: 2,
    build: (oc, scope) =>
      strip(
        oc,
        scope,
        [[0, 0], [50, 0], [50 + 30 * Math.cos(Math.PI / 3), 30 * Math.sin(Math.PI / 3)]],
        [0, rc(2, 2), 0],
        2,
        30,
      ),
    expected: { ok: true, panels: 2, bends: 1, angles: [60], radii: [2] },
  },
  {
    status: 'ready',
    name: 'l135',
    width: 30,
    thickness: 2,
    build: (oc, scope) =>
      strip(
        oc,
        scope,
        [[0, 0], [30, 0], [30 + 20 * Math.cos((3 * Math.PI) / 4), 20 * Math.sin((3 * Math.PI) / 4)]],
        [0, rc(2, 2), 0],
        2,
        30,
      ),
    expected: { ok: true, panels: 2, bends: 1, angles: [135], radii: [2] },
  },
  {
    name: 'hem180',
    width: 30,
    thickness: 2,
    status: 'ready',
    build: (oc, scope) => hemSolid(oc, scope, 3, 2, 30, 30, 20),
    fixedAt: [15, 1, 15],
    expected: { ok: true, panels: 2, bends: 1, angles: [180], radii: [2] },
  },
  {
    status: 'ready',
    name: 'l90Hole',
    width: 40,
    thickness: 2,
    build: (oc, scope) => {
      const l = strip(oc, scope, [[0, 0], [49, 0], [49, 29]], [0, rc(2, 2), 0], 2, 40)
      return cut(oc, scope, l, [bore(oc, scope, [40, 16, 20], [1, 0, 0], 3, 30)])
    },
    expected: { ok: true, panels: 2, bends: 1, area: 76.5238934211693 * 40 - Math.PI * 9 },
  },
  {
    name: 'coplanarPanels',
    width: 60,
    thickness: 2,
    status: 'ready',
    fixedAt: [50, 30, 2],
    build: (oc, scope) =>
      fuse(
        oc,
        scope,
        makeBoxAt(oc, scope, [0, 0, 0], 50.01, 60, 2),
        [makeBoxAt(oc, scope, [49.99, 0, 0], 50.01, 60, 2)],
      ),
    expected: { ok: true, panels: 1, bends: 0, area: 6000 },
  },
  {
    status: 'ready',
    name: 'thicknessEntered',
    width: 60,
    thickness: 2,
    enteredThickness: 1.5,
    build: (oc, scope) => strip(oc, scope, [[0, 0], [100, 0]], [0, 0], 2, 60),
    expected: { ok: false, code: 'thickness_mismatch' },
  },
  {
    status: 'ready',
    name: 'tubeRolled',
    width: 20,
    thickness: 2,
    fixedKind: 'cylinder',
    build: (oc, scope) => makeCylinder(oc, scope, [0, 0, 0], [0, 0, 1], 10, 20),
    expected: { ok: false, code: 'rolled_surface' },
  },
  {
    status: 'ready',
    name: 'coneRolled',
    width: 20,
    thickness: 2,
    fixedKind: 'cone',
    build: (oc, scope) => makeCone(oc, scope, [0, 0, 0], [0, 0, 1], 10, 0, 20),
    expected: { ok: false, code: 'rolled_surface' },
  },
  {
    status: 'ready',
    name: 'wedge',
    width: 40,
    thickness: 2,
    build: (oc, scope) => {
      const edges = [
        makeLineEdge(oc, scope, [0, 0, 0], [100, 0, 0]),
        makeLineEdge(oc, scope, [100, 0, 0], [100, 3, 0]),
        makeLineEdge(oc, scope, [100, 3, 0], [0, 2, 0]),
        makeLineEdge(oc, scope, [0, 2, 0], [0, 0, 0]),
      ]
      const wire = makeWire(oc, scope, edges, { requireClosed: true })
      const face = makeFaceFromWire(oc, scope, wire)
      return makePrism(oc, scope, face, [0, 0, 1], 40)
    },
    expected: { ok: false, code: 'not_constant_thickness' },
  },
  {
    name: 'countersink',
    width: 60,
    thickness: 2,
    status: 'pending',
    reason: 'the countersink boolean does not leave the fixed face pair isolated as the plate skins in this build; the cone-to-hole note path is implemented but the fixture body is not a clean sheet',
    fixedAt: [50, 30, 0],
    build: (oc, scope) => {
      const plate = makeBoxAt(oc, scope, [0, 0, 0], 100, 60, 2)
      return cut(oc, scope, plate, [
        bore(oc, scope, [50, 30, -5], [0, 0, 1], 3, 20),
        coneCutter(oc, scope, [50, 30, 4], [0, 0, -1], 6, 3, 2.5),
      ])
    },
    expected: { ok: true, panels: 1, bends: 0, notes: ['countersink'] },
  },
  {
    status: 'pending',
    reason: 'the overlapping Z profile self-intersects the wire in this build before the flat can refuse FlatOverlap',
    name: 'overlap',
    width: 30,
    thickness: 2,
    build: () => {
      throw new Error('fixture overlap is not authored yet')
    },
    expected: { ok: false, code: 'flat_overlap' },
  },
  {
    name: 'uGapEqualsT',
    width: 30,
    thickness: 2,
    status: 'ready',
    build: (oc, scope) => hemSolid(oc, scope, 2, 2, 30, 30, 20),
    fixedAt: [15, 1, 15],
    expected: { ok: true, panels: 2, bends: 1, angles: [180], radii: [1] },
  },
  {
    status: 'pending',
    reason: 'a cut that splits the bend face without also splitting a panel needs a slot cutter placed on the bend tangent; not authored',
    name: 'splitBend',
    width: 40,
    thickness: 2,
    build: () => {
      throw new Error('fixture splitBend is not authored yet')
    },
    expected: { ok: true, panels: 2, bends: 1 },
  },
  {
    status: 'pending',
    reason: 'the STEP BSpline-bend fixture file is not in the corpus yet',
    name: 'bsplineBend',
    width: 40,
    thickness: 2,
    build: () => {
      throw new Error('fixture bsplineBend is not authored yet')
    },
    expected: { ok: true, panels: 2, bends: 1, notes: ['cylinder_fit'] },
  },
  {
    name: 'wrapCut',
    width: 40,
    thickness: 2,
    status: 'pending',
    reason: 'a box cutter through a bend has non-radial walls, so the side classifier refuses NonNormalSide; the annular-sector cutter needed for a wrap cut is not authored',
    fixedAt: [23, 1, 20],
    build: (oc, scope) => {
      const l = strip(oc, scope, [[0, 0], [49, 0], [49, 29]], [0, rc(2, 2), 0], 2, 40)
      return cut(oc, scope, l, [makeBoxAt(oc, scope, [44, 1, 10], 8, 4, 20)])
    },
    expected: { ok: true, panels: 2, bends: 1, notes: [] },
  },
  {
    name: 'postFormHole',
    width: 40,
    thickness: 2,
    status: 'pending',
    reason: 'the radial bore opens only on the B skin in this build, so no A-side hole loop reaches the flat and the post-form note path is unexercised',
    fixedAt: [23, 1, 20],
    build: (oc, scope) => {
      const l = strip(oc, scope, [[0, 0], [49, 0], [49, 29]], [0, rc(2, 2), 0], 2, 40)
      return cut(oc, scope, l, [bore(oc, scope, [46, 3, 20], [1, 0, 0], 2, 20)])
    },
    expected: { ok: true, panels: 2, bends: 1, notes: ['post_form_hole'] },
  },
  {
    name: 'straddleHole',
    width: 40,
    thickness: 2,
    status: 'pending',
    reason: 'the straddling bore opens only on one skin in this build, so no A-side hole loop crosses the tangent and the straddle note path is unexercised',
    fixedAt: [23, 1, 20],
    build: (oc, scope) => {
      const l = strip(oc, scope, [[0, 0], [49, 0], [49, 29]], [0, rc(2, 2), 0], 2, 40)
      return cut(oc, scope, l, [bore(oc, scope, [40, 3, 20], [1, 0, 0], 2, 30)])
    },
    expected: { ok: true, panels: 2, bends: 1, notes: ['hole_straddles_bend'] },
  },
  {
    name: 'cornerRound',
    width: 2,
    thickness: 2,
    status: 'ready',
    fixedAt: [50, 30, 2],
    canonicalize: true,
    build: (oc, scope) => {
      const plate = makeBoxAt(oc, scope, [0, 0, 0], 100, 60, 2)
      return filletEdge(oc, scope, plate, edgeNear(oc, scope, plate, [0, 0, 1], true), 5)
    },
    expected: { ok: true, panels: 1, bends: 0 },
  },
  {
    name: 'skinFillet',
    width: 60,
    thickness: 2,
    status: 'ready',
    fixedAt: [50, 30, 2],
    canonicalize: true,
    build: (oc, scope) => {
      const plate = makeBoxAt(oc, scope, [0, 0, 0], 100, 60, 2)
      return filletEdge(oc, scope, plate, edgeNear(oc, scope, plate, [50, 0, 2], true), 1)
    },
    expected: { ok: false, code: 'skin_edge_break' },
  },
  {
    status: 'pending',
    reason: 'a chamfer on a vertical edge is a normal side face in this classifier; a fixture whose side leans off the sheet normal is not authored',
    name: 'bevelSide',
    width: 60,
    thickness: 2,
    fixedAt: [50, 30, 2],
    canonicalize: true,
    build: (oc, scope) => {
      const plate = makeBoxAt(oc, scope, [0, 0, 0], 100, 60, 2)
      return chamferEdge(oc, scope, plate, edgeNear(oc, scope, plate, [0, 0, 1], true), 1)
    },
    expected: { ok: false, code: 'non_normal_side' },
  },
  {
    name: 'dimple',
    width: 60,
    thickness: 2,
    status: 'ready',
    fixedAt: [50, 30, 2],
    build: (oc, scope) =>
      fuse(oc, scope, makeBoxAt(oc, scope, [0, 0, 0], 100, 60, 2), [makeSphereAt(oc, scope, [50, 30, 2], 1)]),
    expected: { ok: true, panels: 1, bends: 0, notes: ['form_inside_panel'] },
  },
  {
    name: 'dimpleTouchesBend',
    width: 40,
    thickness: 2,
    status: 'ready',
    fixedAt: [23, 1, 20],
    build: (oc, scope) => {
      const l = strip(oc, scope, [[0, 0], [49, 0], [49, 29]], [0, rc(2, 2), 0], 2, 40)
      return fuse(oc, scope, l, [makeSphereAt(oc, scope, [48.8, 5.8, 20], 3)])
    },
    expected: { ok: false, code: 'form_touches_bend' },
  },
  {
    name: 'louver',
    width: 60,
    thickness: 2,
    status: 'ready',
    fixedAt: [50, 30, 2],
    build: (oc, scope) =>
      fuse(oc, scope, makeBoxAt(oc, scope, [0, 0, 0], 100, 60, 2), [makeSphereAt(oc, scope, [100, 30, 2], 5)]),
    expected: { ok: false, code: 'lanced_form' },
  },
  {
    name: 'closedBox',
    width: 30,
    thickness: 2,
    status: 'ready',
    build: (oc, scope) => ringSolid(oc, scope, 40, 3, 2, 30),
    expected: { ok: false, code: 'closed_loop' },
  },
  {
    status: 'pending',
    reason: 'the sphere corner patches of a vertical-bend box need a box whose four vertical bends meet in spherical patches; not authored',
    name: 'sphereCorners',
    width: 30,
    thickness: 2,
    build: () => {
      throw new Error('fixture sphereCorners is not authored yet')
    },
    expected: { ok: false, code: 'unsupported_corner_patch' },
  },
  {
    name: 'boxWithGaps',
    width: 30,
    thickness: 2,
    status: 'ready',
    build: (oc, scope) =>
      strip(oc, scope, [[0, 0], [40, 0], [40, 40], [0, 40], [0, 20]], [0, rc(2, 2), rc(2, 2), rc(2, 2), 0], 2, 30),
    fixedAt: [20, 1, 15],
    expected: { ok: true, panels: 4, bends: 3 },
  },
  {
    name: 'panelThickness203',
    width: 60,
    thickness: 2,
    status: 'ready',
    fixedAt: [25, 30, 2],
    build: (oc, scope) =>
      fuse(
        oc,
        scope,
        makeBoxAt(oc, scope, [0, 0, 0], 50, 60, 2),
        [makeBoxAt(oc, scope, [50, 0, 0], 50, 60, 2.03)],
      ),
    expected: { ok: false, code: 'thickness_mismatch' },
  },
  {
    name: 'bentThickness203',
    width: 60,
    thickness: 2,
    status: 'ready',
    fixedAt: [25, 30, 2],
    build: (oc, scope) =>
      fuse(
        oc,
        scope,
        makeBoxAt(oc, scope, [0, 0, 0], 50, 60, 2),
        [
          makeBoxAt(oc, scope, [50, 0, 0], 2, 30, 20),
          makeBoxAt(oc, scope, [50, 30, 0], 2.03, 30, 20),
        ],
      ),
    expected: { ok: false, code: 'thickness_mismatch' },
  },
  {
    name: 'twoTabs',
    width: 10,
    thickness: 2,
    status: 'ready',
    fixedAt: [20, 10, 2],
    build: (oc, scope) =>
      fuse(
        oc,
        scope,
        makeBoxAt(oc, scope, [0, 0, 0], 40, 20, 2),
        [partialFlangeTab(oc, scope, 0, 10), partialFlangeTab(oc, scope, 20, 10)],
      ),
    expected: {
      ok: true,
      panels: 3,
      bends: 2,
      angles: [90, 90],
      radii: [2, 2],
      directions: ['up', 'up'],
      area: 40 * 20 + 2 * 10 * ((Math.PI / 2) * (2 + 0.44 * 2) + 26),
    },
  },
  {
    // A plate with a 20 mm wide flange tab along the middle of its 100 mm
    // right edge: a partial bend with no notch or relief.
    name: 'partialFlange',
    width: 20,
    thickness: 2,
    status: 'ready',
    fixedAt: [50, 30, 2],
    build: (oc, scope) => {
      const plate = makeBoxAt(oc, scope, [0, 0, 0], 100, 60, 2)
      const outer = makeCylinder(oc, scope, [100, 20, 4], [0, 1, 0], 4, 20)
      const inner = makeCylinder(oc, scope, [100, 20, 4], [0, 1, 0], 2, 20)
      const ring = cut(oc, scope, outer, [inner])
      const quarter = common(oc, scope, ring, makeBoxAt(oc, scope, [100, 20, 0], 4, 20, 4))
      const flange = makeBoxAt(oc, scope, [102, 20, 4], 2, 20, 26)
      return fuse(oc, scope, plate, [quarter, flange])
    },
    expected: {
      ok: true,
      panels: 2,
      bends: 1,
      angles: [90],
      radii: [2],
      directions: ['up'],
      area: 6000 + (Math.PI / 2 * (2 + 0.44 * 2) + 26) * 20,
    },
  },
]

export { bore, coneCutter, cut, fuse, makeBoxAt }
