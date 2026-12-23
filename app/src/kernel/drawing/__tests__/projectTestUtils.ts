// Shared fixtures and builders for the real-OCC drawing projection suite.
// Kept out of the `.test.ts` naming so vitest does not run it as a suite.

import { loadOcc } from '../../occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { resetSketchSolver, setSketchSolver, setSketchTopology } from '../../features/sketch'
import { runEphemeralBuild, setSolveLocalsForTest } from '../../solveLocally'
import type { OccModule } from '../../occ/occTypes'
import type { PartResult } from '../../../types/cad'
import type { ViewFrame } from '../types'

export const oc = await loadOcc()
export const solveBytes = loadSolver()
export const topologyBytes = loadTopology()

/** Install the real OCC module and Rust sketch solver into the solve engine. */
export function installProjectionKernel(): void {
  if (!oc || !solveBytes) throw new Error('projection kernel needs OCC and the Rust sketch solver')
  resetSketchSolver()
  setSketchSolver(solveBytes)
  setSketchTopology(topologyBytes)
  setSolveLocalsForTest(async () => oc as OccModule)
}

/** Remove the injected loader so a later file starts from the production one. */
export function uninstallProjectionKernel(): void {
  setSolveLocalsForTest(null)
  resetSketchSolver()
}

// Named orientations from the architecture file: Front x +X y +Y, Top x +X
// y -Z, Right x -Z y +Y. The viewer stands at -dir.
const R3 = Math.sqrt(3)
const R2 = Math.sqrt(2)

export const FRAMES: Record<'front' | 'top' | 'right' | 'iso', ViewFrame> = {
  front: { origin: [0, 0, 0], dir: [0, 0, -1], x_dir: [1, 0, 0] },
  top: { origin: [0, 0, 0], dir: [0, -1, 0], x_dir: [1, 0, 0] },
  right: { origin: [0, 0, 0], dir: [-1, 0, 0], x_dir: [0, 0, -1] },
  iso: {
    origin: [0, 0, 0],
    dir: [-1 / R3, -1 / R3, -1 / R3],
    x_dir: [1 / R2, 0, -1 / R2],
  },
}

export const FOUR_VIEWS: ViewFrame[] = [FRAMES.front, FRAMES.top, FRAMES.right, FRAMES.iso]

/** A four-line rectangle sketch, fully constrained. */
export function rectSketch(
  id: string,
  w: number,
  h: number,
  plane = '@builtin_plane_front',
  opts: { offsetX?: number; offsetY?: number } = {},
): Record<string, unknown> {
  const ox = opts.offsetX ?? 0
  const oy = opts.offsetY ?? 0
  return {
    id, kind: 'sketch', label: 'Rectangle', plane,
    entities: [
      { id: 'bottom', kind: 'line' }, { id: 'right', kind: 'line' },
      { id: 'top', kind: 'line' }, { id: 'left', kind: 'line' },
    ],
    initial: {
      bottom: [ox, oy, ox + w, oy], right: [ox + w, oy, ox + w, oy + h],
      top: [ox + w, oy + h, ox, oy + h], left: [ox, oy + h, ox, oy],
    },
    constraints: [
      { id: 'c1', kind: 'coincident', a: { entity: 'bottom', point: 'end' }, b: { entity: 'right', point: 'start' } },
      { id: 'c2', kind: 'coincident', a: { entity: 'right', point: 'end' }, b: { entity: 'top', point: 'start' } },
      { id: 'c3', kind: 'coincident', a: { entity: 'top', point: 'end' }, b: { entity: 'left', point: 'start' } },
      { id: 'c4', kind: 'coincident', a: { entity: 'left', point: 'end' }, b: { entity: 'bottom', point: 'start' } },
      { id: 'c5', kind: 'horizontal', target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal', target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical', target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical', target: { entity: 'left' } },
      { id: 'c9', kind: 'length', target: { entity: 'bottom' }, value: w },
      { id: 'c10', kind: 'length', target: { entity: 'left' }, value: h },
    ],
  }
}

/** A circle sketch with a diameter constraint. */
export function circleSketch(
  id: string,
  cx: number,
  cy: number,
  diameter: number,
  plane = '@builtin_plane_top',
): Record<string, unknown> {
  return {
    id, kind: 'sketch', label: 'Circle', plane,
    entities: [{ id: 'c1', kind: 'circle' }],
    initial: { c1: [cx, cy, diameter / 2] },
    constraints: [{ id: 'd1', kind: 'diameter', target: { entity: 'c1' }, value: diameter }],
  }
}

export function extrude(sketch: string, id: string, distance: number, operation = 'new'): Record<string, unknown> {
  return {
    id, kind: 'extrude',
    extrude: { sketch: `$${sketch}`, distance, direction: 'normal', operation },
  }
}

export function revolve(sketch: string, axis: string, id: string): Record<string, unknown> {
  return {
    id, kind: 'revolve',
    revolve: { sketch: `$${sketch}`, angle: 360, axis: `@${axis}/ax`, operation: 'new' },
  }
}

/** A construction line on the Y axis, the revolve's required pick. */
export function axisSketch(id: string, cx = 0): Record<string, unknown> {
  return {
    id, kind: 'sketch', label: 'Axis', plane: '@builtin_plane_front',
    entities: [{ id: 'ax', kind: 'line', construction: true }],
    initial: { ax: [cx, -10, cx, 10] },
    constraints: [{ id: 'fix', kind: 'fixed', target: { entity: 'ax' } }],
  }
}

/** A closed triangle profile, its own coordinates pinned for the revolve. */
export function triangleProfile(id: string): Record<string, unknown> {
  return {
    id, kind: 'sketch', label: 'Triangle', plane: '@builtin_plane_front',
    entities: [
      { id: 'ab', kind: 'line' }, { id: 'bc', kind: 'line' }, { id: 'ca', kind: 'line' },
    ],
    initial: { ab: [1, 0, 3, 0], bc: [3, 0, 1, 4], ca: [1, 4, 1, 0] },
    constraints: [
      { id: 'f1', kind: 'fixed', target: { entity: 'ab' } },
      { id: 'f2', kind: 'fixed', target: { entity: 'bc' } },
      { id: 'f3', kind: 'fixed', target: { entity: 'ca' } },
    ],
  }
}

/** A half-circle bounded by its diameter, revolved into a sphere. */
export function halfCircleProfile(id: string, radius = 5, cx = 0): Record<string, unknown> {
  return {
    id, kind: 'sketch', label: 'Half circle', plane: '@builtin_plane_front',
    entities: [{ id: 'arc', kind: 'arc' }, { id: 'chord', kind: 'line' }],
    initial: {
      arc: [cx, 0, radius, 90, 270],
      chord: [cx, -radius, cx, radius],
    },
    constraints: [
      { id: 'd1', kind: 'diameter', target: { entity: 'arc' }, value: radius * 2 },
      { id: 'c1', kind: 'coincident', a: { entity: 'arc', point: 'start' }, b: { entity: 'chord', point: 'start' } },
      { id: 'c2', kind: 'coincident', a: { entity: 'arc', point: 'end' }, b: { entity: 'chord', point: 'end' } },
    ],
  }
}

/** A closed spline plus its chord, extruded so the body carries spline edges. */
export function splineProfile(id: string): Record<string, unknown> {
  return {
    id, kind: 'sketch', label: 'Spline', plane: '@builtin_plane_front',
    entities: [{ id: 'spline', kind: 'spline' }, { id: 'chord', kind: 'line' }],
    initial: {
      spline: [0, 0, 2, 6, 8, 6, 10, 0],
      chord: [10, 0, 0, 0],
    },
    constraints: [],
  }
}

/** A sphere with a rectangular pocket cut into its top, fully constrained. */
export function cutSphereProfile(id: string, cx: number, radius = 5): Record<string, unknown>[] {
  const half = radius * 0.4
  return [
    halfCircleProfile(id, radius, cx),
    axisSketch(id + '_axis', cx),
    revolve(id, id + '_axis', id + '_revolve'),
    {
      id: id + '_slot', kind: 'sketch', label: 'Slot', plane: '@builtin_plane_top',
      entities: [{ id: 'bottom', kind: 'line' }, { id: 'right', kind: 'line' }, { id: 'top', kind: 'line' }, { id: 'left', kind: 'line' }],
      initial: {
        bottom: [cx - half, -half, cx + half, -half],
        right: [cx + half, -half, cx + half, half],
        top: [cx + half, half, cx - half, half],
        left: [cx - half, half, cx - half, -half],
      },
      constraints: [
        { id: 'c1', kind: 'coincident', a: { entity: 'bottom', point: 'end' }, b: { entity: 'right', point: 'start' } },
        { id: 'c2', kind: 'coincident', a: { entity: 'right', point: 'end' }, b: { entity: 'top', point: 'start' } },
        { id: 'c3', kind: 'coincident', a: { entity: 'top', point: 'end' }, b: { entity: 'left', point: 'start' } },
        { id: 'c4', kind: 'coincident', a: { entity: 'left', point: 'end' }, b: { entity: 'bottom', point: 'start' } },
        { id: 'c5', kind: 'horizontal', target: { entity: 'bottom' } },
        { id: 'c6', kind: 'horizontal', target: { entity: 'top' } },
        { id: 'c7', kind: 'vertical', target: { entity: 'right' } },
        { id: 'c8', kind: 'vertical', target: { entity: 'left' } },
        { id: 'c9', kind: 'length', target: { entity: 'bottom' }, value: half * 2 },
        { id: 'c10', kind: 'length', target: { entity: 'left' }, value: half * 2 },
        { id: 'c11', kind: 'fixed', target: { entity: 'bottom', point: 'start' } },
      ],
    },
    {
      id: id + '_cut', kind: 'extrude',
      extrude: { sketch: '$' + id + '_slot', distance: radius * 0.6, direction: 'reverse', operation: 'cut' },
    },
  ]
}

/**
 * The report's part: two spheres, each with a rectangular slot cut into its
 * top. The slots leave each sphere's front silhouette a full circle, which is
 * the shape whose left half used to disappear with the seam.
 */
export function cutSpheresSpec(): Record<string, unknown> {
  return { features: [...cutSphereProfile('s1', 0), ...cutSphereProfile('s2', 14)] }
}

/** The plate with a through hole every anchor test starts from. */
export function plateWithHole(distance = 10): Record<string, unknown> {
  return {
    features: [
      rectSketch('sk1', 40, 30),
      extrude('sk1', 'ex1', distance),
      {
        // The plate is on the front plane, so the hole sketch shares it: a top
        // plane point would land outside the 10 mm thickness and drill air.
        id: 'skHole', kind: 'sketch', plane: '@builtin_plane_front',
        entities: [{ id: 'hole', kind: 'point' }],
        initial: { hole: [20, 15] },
        constraints: [],
      },
      {
        id: 'h1', kind: 'hole',
        hole: { sketch: '@skHole', diameter: 8, depth_mode: 'through_all', direction: 'normal', target: '@body_ex1' },
      },
    ],
  }
}

/**
 * A 40 x 30 x 20 plate with an M6x1 blind tapped hole at (20, 15): drilled 5 mm,
 * 12 deep, tapped 8 (shorter than the bore, so the thread end lies inside it).
 * The plate fills z -20..0 and the hole opens on its z = 0 face, the one a front
 * view looks at, so the bore is open to that viewer. `slot` adds a cut that
 * splits the bore wall into two pieces; `inch` restates the same part in inches.
 */
export function threadedPlate(opts: { slot?: boolean; inch?: boolean } = {}): Record<string, unknown> {
  const k = opts.inch ? 1 / 25.4 : 1
  const features: Record<string, unknown>[] = [
    rectSketch('sk1', 40 * k, 30 * k),
    {
      id: 'ex1', kind: 'extrude',
      extrude: { sketch: '$sk1', distance: 20 * k, direction: 'reverse', operation: 'new' },
    },
  ]
  if (opts.slot) {
    // A 2 thick layer cut into the plate at z -6..-4 from the x = 0 side up to
    // x = 30 (a top-plane sketch's v is -z), so a spine keeps the plate in one
    // piece. The hole is drilled across the gap, so its wall comes out in two.
    features.push(rectSketch('skSlot', 31 * k, 2 * k, '@builtin_plane_top', { offsetX: -1 * k, offsetY: 4 * k }))
    features.push(extrude('skSlot', 'ex2', 30 * k, 'cut'))
  }
  features.push(
    {
      id: 'skHole', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'hole', kind: 'point' }],
      initial: { hole: [20 * k, 15 * k] },
      constraints: [],
    },
    {
      id: 'h1', kind: 'hole',
      hole: {
        sketch: '@skHole', diameter: 5 * k, depth_mode: 'blind', depth: 12 * k, direction: 'reverse',
        target: '@body_ex1', thread: { designation: 'M6x1', nominal: 6, pitch: 1 }, thread_depth: 8 * k,
      },
    },
  )
  return opts.inch ? { length_unit: 'inch', features } : { features }
}

export function boxDoc(w = 10, h = 20, d = 30): Record<string, unknown> {
  return { features: [rectSketch('sk1', w, h), extrude('sk1', 'ex1', d)] }
}

/** Separate 10 x 10 x 10 blocks, one body each, starting at the given x. */
export function blocksAlongX(...starts: number[]): Record<string, unknown> {
  return {
    features: starts.flatMap((x, index) => [
      rectSketch(`sk${index}`, 10, 10, '@builtin_plane_front', { offsetX: x }),
      extrude(`sk${index}`, `ex${index}`, 10),
    ]),
  }
}

/** A closed outline of pinned lines and counter-clockwise arcs (centre, radius,
 *  degrees), so the profile is fully constrained as written. */
function pinnedOutline(id: string, curves: readonly number[][]): Record<string, unknown> {
  const name = (index: number) => `e${index}`
  return {
    id, kind: 'sketch', label: 'Outline', plane: '@builtin_plane_front',
    entities: curves.map((curve, index) => ({ id: name(index), kind: curve.length === 4 ? 'line' : 'arc' })),
    initial: Object.fromEntries(curves.map((curve, index) => [name(index), curve])),
    constraints: curves.map((_curve, index) => ({ id: `f${index}`, kind: 'fixed', target: { entity: name(index) } })),
  }
}

/**
 * Three bars along z whose cross sections are the shapes a hatcher gets wrong:
 * a 60 mm L with a rounded outer and a filleted inner corner (its outline walks
 * one arc each way), a 60 mm U, and a ring of radii 30 and 15 round (210, 30).
 */
export function sectionProfiles(): Record<string, unknown> {
  return {
    features: [
      pinnedOutline('skL', [
        [12, 0, 60, 0], [60, 0, 60, 18], [60, 18, 27, 18], [27, 27, 9, 180, 270],
        [18, 27, 18, 60], [18, 60, 0, 60], [0, 60, 0, 12], [12, 12, 12, 180, 270],
      ]),
      extrude('skL', 'exL', 10),
      pinnedOutline('skU', [
        [90, 0, 150, 0], [150, 0, 150, 60], [150, 60, 135, 60], [135, 60, 135, 15],
        [135, 15, 105, 15], [105, 15, 105, 60], [105, 60, 90, 60], [90, 60, 90, 0],
      ]),
      extrude('skU', 'exU', 10),
      circleSketch('skR', 210, 30, 60, '@builtin_plane_front'),
      extrude('skR', 'exR', 10),
      circleSketch('skB', 210, 30, 30, '@builtin_plane_front'),
      {
        id: 'exB', kind: 'extrude',
        extrude: { sketch: '$skB', distance: 10, direction: 'normal', operation: 'cut', target: '@body_exR' },
      },
    ],
  }
}

/** The bottom-left vertical edge of the 20-cube, as the query a click stores. */
async function verticalEdgeQuery(): Promise<string> {
  const query = await runEphemeralBuild(boxDoc(20, 20, 20), undefined, (built) => {
    const part = (built.response.bodies as Record<string, PartResult>)['body_ex1']
    const edges = part?.edges ?? []
    const index = edges.findIndex(
      (edge) => edge.kind === 'line' && Math.abs(edge.end[2] - edge.start[2]) > 15,
    )
    return index >= 0 ? (part.edge_queries?.[index] ?? '') : ''
  })
  if (query === null || query === '') throw new Error('no vertical edge query for the fillet fixture')
  return query
}

/** The six golden-fixture parts, shared by the fixture writer and the naming pin. */
export async function fixtureSpecs(): Promise<Record<string, { spec: Record<string, unknown>; unitToMm: number }>> {
  const filletQuery = await verticalEdgeQuery()
  return {
    box: { spec: boxDoc(10, 20, 30), unitToMm: 1 },
    'box-hole': { spec: plateWithHole(10), unitToMm: 1 },
    cylinder: {
      spec: { features: [circleSketch('sk1', 0, 0, 10), extrude('sk1', 'ex1', 20)] },
      unitToMm: 1,
    },
    'fillet-block': {
      spec: {
        features: [
          rectSketch('sk1', 20, 20),
          extrude('sk1', 'ex1', 20),
          { id: 'f1', kind: 'fillet', edges: [filletQuery], radius: 3 },
        ],
      },
      unitToMm: 1,
    },
    'inch-plate': {
      spec: {
        length_unit: 'inch',
        features: [rectSketch('sk1', 4, 3), extrude('sk1', 'ex1', 0.5)],
      },
      unitToMm: 25.4,
    },
    'two-bodies': {
      spec: {
        features: [
          rectSketch('sk1', 10, 10),
          extrude('sk1', 'ex1', 10),
          rectSketch('sk2', 10, 10, '@builtin_plane_top', { offsetX: 20 }),
          extrude('sk2', 'ex2', 10),
        ],
      },
      unitToMm: 1,
    },
    'spline-block': {
      spec: { features: [splineProfile('sk1'), extrude('sk1', 'ex1', 5)] },
      unitToMm: 1,
    },
    'revolve-cone': {
      spec: { features: [triangleProfile('skp'), axisSketch('skax'), revolve('skp', 'skax', 'rv1')] },
      unitToMm: 1,
    },
    'revolve-sphere': {
      spec: { features: [halfCircleProfile('skp'), axisSketch('skax'), revolve('skp', 'skax', 'rv1')] },
      unitToMm: 1,
    },
    'revolve-torus': {
      spec: {
        features: [
          circleSketch('skp', 5, 0, 4, '@builtin_plane_front'),
          axisSketch('skax'),
          revolve('skp', 'skax', 'rv1'),
        ],
      },
      unitToMm: 1,
    },
    'cut-spheres': { spec: cutSpheresSpec(), unitToMm: 1 },
    'threaded-plate': { spec: threadedPlate(), unitToMm: 1 },
  }
}
