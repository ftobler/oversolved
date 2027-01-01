// @vitest-environment node
//
// The sheet bend through the real kernel: a straight sketch line across a
// tracked panel becomes a revolved bend zone between a fixed panel side and a
// rigidly moved moving side, with the flat pattern preserved.

import { describe, it, expect } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { SharedHarness } from '@/kernel/occ/sharedHarness'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { selectByPredicate, type Predicate } from '@/kernel/select'
import { shapeBndBox } from '@/kernel/occ/primitives'
import { mintFaceUuid, sheetFacePath } from '@/kernel/constructionName'
import { constructionUuidToken, makeAncestryQuery } from '@/kernel/query'
import type { OccShape } from '@/kernel/occ/occTypes'
import type { PartResult, SketchData } from '@/types/cad'
import type { SheetResult } from '@/kernel/sheet/sheetState'
import type { SheetModelByUuid } from '@/kernel/sheet/sheetTypes'
import { sampleFlatLoop } from '@/kernel/sheet/sheetBend'
import { nameSheetPiece, rectangle, type Vec3 } from '@/kernel/sheet/bendRevolve'
import { lastStore, rectSketch, type Dict } from '@/kernel/sheet/__fixtures__/trackedParts'

const installed = occInstalled()
const oc = installed ? await loadOcc() : null
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc !== null && solveBytes !== null

function plateDoc(length = 60, width = 20, thickness = 1): Dict {
  return {
    features: [
      rectSketch('sk1', length, width),
      { id: 'ex1', kind: 'extrude', label: 'Plate', sketch: '$sk1', distance: thickness, operation: 'new' },
    ],
  }
}

function faceQuery(doc: Dict, where: Predicate): string {
  const h = new SharedHarness(oc!)
  try {
    const response = h.run(doc)
    const selection = selectByPredicate(
      { kind: 'face', where },
      response.bodies as unknown as Record<string, PartResult>,
      response.sheets as unknown as Record<string, SheetResult>,
    )
    if (selection.queries.length === 0) throw new Error('the selector named no face')
    return selection.queries[0]
  } finally {
    h.table.disposeAll()
  }
}

function topFaceQuery(doc: Dict): string {
  return faceQuery(doc, { extreme: { axis: [0, 0, 1], side: 'max' } })
}

function start(face: string, extra: Dict = {}): Dict {
  return {
    id: 'sm1', kind: 'sheet_metal_start', label: 'Convert',
    sheet_metal_start: { fixed_face: face, k_factor: 0.5, default_radius: 1, ...extra },
  }
}

function lineSketch(
  id = 'skline',
  x = 30,
  y0 = -5,
  y1 = 25,
  opts: { plane?: string; kind?: 'line' | 'arc' } = {},
): Dict {
  const kind = opts.kind ?? 'line'
  const params = kind === 'arc' ? [0, 0, 5, 0, 90] : [x, y0, x, y1]
  return {
    id, kind: 'sketch', label: 'Bend line', plane: opts.plane ?? '@builtin_plane_front',
    entities: [{ id: 'line1', kind }],
    initial: { line1: params },
    constraints: [{ id: 'c1', kind: 'fixed', target: { entity: 'line1' } }],
  }
}

function bend(id: string, line: string, extra: Dict = {}): Dict {
  return {
    id, kind: 'sheet_bend', label: 'Bend',
    sheet_bend: {
      line, angle: 90, direction: 'up', fixed_side: 'left', line_position: 'middle', ...extra,
    },
  }
}

function flange(id: string, edges: string[], extra: Dict = {}): Dict {
  return {
    id, kind: 'sheet_edge_flange', label: 'Edge flange',
    sheet_edge_flange: {
      edges, length: 10, length_ref: 'outer', angle: 90, direction: 'up', ...extra,
    },
  }
}

function trackedDoc(
  extras: readonly Dict[] = [],
  opts: { length?: number; width?: number; thickness?: number; k?: number } = {},
): Dict {
  const base = plateDoc(opts.length ?? 60, opts.width ?? 20, opts.thickness ?? 1)
  const face = topFaceQuery(base)
  return {
    features: [
      ...(base.features as Dict[]),
      start(face, opts.k === undefined ? {} : { k_factor: opts.k }),
      ...extras,
    ],
  }
}

type TrackedSheetResult = SheetResult & {
  model: NonNullable<SheetResult['model']>
  flat: NonNullable<SheetResult['flat']>
}

function sheetOf(response: { sheets?: Record<string, SheetResult> }): TrackedSheetResult {
  const sheet = response.sheets?.body_ex1
  if (sheet === undefined || sheet.model === null || sheet.flat === null) {
    throw new Error('the body was not recognized as a tracked sheet')
  }
  return sheet as TrackedSheetResult
}

function row(h: SharedHarness, response: Parameters<SharedHarness['res']>[0], id: string): Dict {
  return h.res(response, id)
}

function outlineEdgeQuery(doc: Dict, where: Predicate, role: 'outline_a' | 'outline_b' = 'outline_a'): string {
  const h = new SharedHarness(oc!)
  try {
    const response = h.run(doc)
    const selection = selectByPredicate(
      { kind: 'edge', where: { and: [{ sheet: { role, panel: 'fixed' } }, where] } },
      response.bodies as unknown as Record<string, PartResult>,
      response.sheets as unknown as Record<string, SheetResult>,
    )
    if (selection.queries.length === 0) throw new Error('the selector named no outline edge')
    return selection.queries[0]
  } finally {
    h.table.disposeAll()
  }
}

function flatSpan(flat: NonNullable<SheetResult['flat']>): { max: number; min: number } {
  const [lo, hi] = flat.bbox
  const dx = hi[0] - lo[0]
  const dy = hi[1] - lo[1]
  return { max: Math.max(dx, dy), min: Math.min(dx, dy) }
}

function panelFlatSpan(panel: SheetModelByUuid['panels'][number]): { x: number; y: number } {
  const points = panel.loops.flatMap((loop) => sampleFlatLoop(loop))
  const xs = points.map((p) => p[0])
  const ys = points.map((p) => p[1])
  return {
    x: Math.max(...xs) - Math.min(...xs),
    y: Math.max(...ys) - Math.min(...ys),
  }
}

function partBBox(h: SharedHarness, response: Parameters<SharedHarness['res']>[0]) {
  const part = lastStore(response as never).body_ex1
  if (part === undefined || part.shape === null) throw new Error('the bend body is missing')
  const scope = new DisposeScope()
  try {
    return shapeBndBox(oc!, scope, h.table.get<OccShape>(part.shape))
  } finally {
    scope.dispose()
  }
}

describe.skipIf(!ready)('the sheet bend (real OCC)', () => {
  it('bends a 60 x 20 x 1 plate 90 degrees up along x = 30 and keeps the 60 x 20 flat', () => {
    const doc = {
      features: [...(trackedDoc([lineSketch('skline', 30)]).features as Dict[]), bend('sb1', '@skline/line1')],
    }
    const h = new SharedHarness(oc!)
    try {
      const response = h.run(doc)
      expect(row(h, response, 'sb1'), JSON.stringify(row(h, response, 'sb1'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(response)
      expect(sheet.model.panels).toHaveLength(2)
      expect(sheet.model.bends).toHaveLength(1)
      const span = flatSpan(sheet.flat)
      expect(span.max).toBeCloseTo(60, 6)
      expect(span.min).toBeCloseTo(20, 6)
      expect(sheet.flat.area).toBeCloseTo(1200, 4)
      const expectedId = mintFaceUuid(sheetFacePath('sb1', 'bend_inner', 'skline/line1'))
      expect(sheet.model.bends[0].id).toBe(expectedId)
      expect(sheet.face_uuids).toContain(expectedId)
      expect(sheet.model.bends[0].bend_angle).toBeCloseTo(Math.PI / 2, 6)
      expect(sheet.model.bends[0].inner_radius).toBeCloseTo(1, 6)
      expect(sheet.model.bends[0].direction).toBe('up')

      const ba = (Math.PI / 2) * (1 + 0.5 * 1)
      const fixedSpan = panelFlatSpan(sheet.model.panels[sheet.model.fixed_panel])
      expect(fixedSpan.y).toBeCloseTo(30 - ba / 2, 5)
      expect(fixedSpan.x).toBeCloseTo(20, 5)
      const box = partBBox(h, response)
      expect(box.max[0]).toBeCloseTo(30 - ba / 2 + 1 + 1, 4)
      expect(box.max[2]).toBeCloseTo(1 + 1 + (30 - ba / 2), 4)
      expect(box.min[0]).toBeCloseTo(0, 4)
      expect(box.min[2]).toBeCloseTo(0, 4)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('accepts a sketch line drawn on the A skin plane', () => {
    const base = plateDoc(60, 20, 1)
    const face = topFaceQuery(base)
    const doc = {
      features: [
        ...(base.features as Dict[]),
        start(face),
        lineSketch('skline', 0, -15, 15, { plane: face }),
        bend('sb1', '@skline/line1'),
      ],
    }
    const h = new SharedHarness(oc!)
    try {
      const response = h.run(doc)
      expect(row(h, response, 'sb1'), JSON.stringify(row(h, response, 'sb1'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(response)
      expect(sheet.model.panels).toHaveLength(2)
      expect(sheet.model.bends).toHaveLength(1)
      expect(sheet.flat.area).toBeCloseTo(1200, 4)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('fixed_side right moves the other side and keeps the fixed side face UUIDs', () => {
    const convert = trackedDoc([])
    const probe = new SharedHarness(oc!)
    try {
      const response = probe.run(convert)
      const sheet = sheetOf(response)
      const fixedSkin = sheet.roles.face_roles.find(
        (entry) => entry.role === 'a_skin' && entry.panel === sheet.model.fixed_panel,
      )
      expect(fixedSkin?.face).toBeTruthy()
      const originalUuid = fixedSkin!.face as string

      const rightDoc = {
        features: [
          ...(convert.features as Dict[]),
          lineSketch('skline', 30),
          bend('sb1', '@skline/line1', { fixed_side: 'right' }),
        ],
      }
      const h = new SharedHarness(oc!)
      try {
        const bent = h.run(rightDoc)
        expect(row(h, bent, 'sb1'), JSON.stringify(row(h, bent, 'sb1'))).toMatchObject({ status: 'ok' })
        const resultSheet = sheetOf(bent)
        expect(resultSheet.model.panels).toHaveLength(2)
        expect(resultSheet.model.bends).toHaveLength(1)
        expect(resultSheet.face_uuids).toContain(originalUuid)
        const fixedPanel = resultSheet.model.panels[resultSheet.model.fixed_panel]
        expect([...fixedPanel.a_faces, ...fixedPanel.b_faces]).toContain(originalUuid)
        const ba = (Math.PI / 2) * (1 + 0.5 * 1)
        expect(panelFlatSpan(fixedPanel).y).toBeCloseTo(30 - ba / 2, 5)
      } finally {
        h.table.disposeAll()
      }
    } finally {
      probe.table.disposeAll()
    }
  }, 240_000)

  it('line_position start, middle and end sets the fixed panel flat length and keeps 60 x 20', () => {
    const ba = (Math.PI / 2) * (1 + 0.5 * 1)
    const expected: Array<[string, number]> = [
      ['start', 30],
      ['middle', 30 - ba / 2],
      ['end', 30 - ba],
    ]
    for (const [position, length] of expected) {
      const doc = {
        features: [
          ...(trackedDoc([lineSketch('skline', 30)]).features as Dict[]),
          bend('sb1', '@skline/line1', { line_position: position }),
        ],
      }
      const h = new SharedHarness(oc!)
      try {
        const response = h.run(doc)
        expect(row(h, response, 'sb1'), `${position}: ${JSON.stringify(row(h, response, 'sb1'))}`)
          .toMatchObject({ status: 'ok' })
        const sheet = sheetOf(response)
        expect(sheet.model.panels, position).toHaveLength(2)
        expect(sheet.model.bends, position).toHaveLength(1)
        expect(panelFlatSpan(sheet.model.panels[sheet.model.fixed_panel]).y, position).toBeCloseTo(length, 5)
        const span = flatSpan(sheet.flat)
        expect(span.max, position).toBeCloseTo(60, 6)
        expect(span.min, position).toBeCloseTo(20, 6)
        expect(sheet.flat.area, position).toBeCloseTo(1200, 4)
      } finally {
        h.table.disposeAll()
      }
    }
  }, 240_000)

  it('moves the bend with the sketch line and keeps the bend face UUIDs', () => {
    const h = new SharedHarness(oc!)
    try {
      const first = h.run({
        features: [
          ...(trackedDoc([lineSketch('skline', 30)]).features as Dict[]),
          bend('sb1', '@skline/line1'),
        ],
      })
      const firstSheet = sheetOf(first)
      const firstBend = firstSheet.model.bends[0]
      const firstInner = firstBend.inner_faces[0]
      const firstOuter = firstBend.outer_faces[0]
      expect(row(h, first, 'sb1')).toMatchObject({ status: 'ok' })

      const second = h.run({
        features: [
          ...(trackedDoc([lineSketch('skline', 25)]).features as Dict[]),
          bend('sb1', '@skline/line1'),
        ],
      })
      expect(row(h, second, 'sb1'), JSON.stringify(row(h, second, 'sb1'))).toMatchObject({ status: 'ok' })
      const secondSheet = sheetOf(second)
      const secondBend = secondSheet.model.bends[0]
      expect(secondBend.id).toBe(firstBend.id)
      expect(secondBend.inner_faces[0]).toBe(firstInner)
      expect(secondBend.outer_faces[0]).toBe(firstOuter)
      const ba = (Math.PI / 2) * (1 + 0.5 * 1)
      expect(panelFlatSpan(secondSheet.model.panels[secondSheet.model.fixed_panel]).y)
        .toBeCloseTo(25 - ba / 2, 5)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('resolves a downstream hole on the moving panel after the bend line moves', () => {
    const probe = new SharedHarness(oc!)
    let movingFace: string
    try {
      const base = probe.run({
        features: [
          ...(trackedDoc([lineSketch('skline', 30)]).features as Dict[]),
          bend('sb1', '@skline/line1'),
        ],
      })
      const sheet = sheetOf(base)
      const rowEntry = sheet.roles.face_roles.find(
        (entry) => entry.role === 'a_skin' && entry.panel !== null && entry.panel !== sheet.model.fixed_panel,
      )
      expect(rowEntry?.face).toBeTruthy()
      movingFace = rowEntry!.face as string
    } finally {
      probe.table.disposeAll()
    }
    const movingFaceQuery = makeAncestryQuery([constructionUuidToken(movingFace)], 'flatface')
    const downstream = (x: number): Dict => ({
      features: [
        ...(trackedDoc([lineSketch('skline', x)]).features as Dict[]),
        bend('sb1', '@skline/line1'),
        {
          id: 'skh', kind: 'sketch', label: 'Moving hole', plane: movingFaceQuery,
          entities: [{ id: 'p1', kind: 'point' }],
          initial: { p1: [0, 0] },
          constraints: [{ id: 'c1', kind: 'fixed', target: { entity: 'p1' } }],
        },
        {
          id: 'ho1', kind: 'hole', label: 'Moving hole',
          hole: { sketch: '@skh', diameter: 4, depth_mode: 'through_all', direction: 'reverse' },
        },
      ],
    })
    const h = new SharedHarness(oc!)
    try {
      const first = h.run(downstream(30))
      expect(row(h, first, 'ho1'), JSON.stringify(row(h, first, 'ho1'))).toMatchObject({ status: 'ok' })
      const moved = h.run(downstream(25))
      expect(row(h, moved, 'ho1'), JSON.stringify(row(h, moved, 'ho1'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(moved)
      expect(sheet.model.panels).toHaveLength(2)
      expect(sheet.model.bends).toHaveLength(1)
      expect(sheet.flat.holes).toHaveLength(1)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('refuses a line ending inside the panel, an arc, and a line off the panel plane', () => {
    const cases: Array<[string, Dict, string]> = [
      [
        'line ending inside',
        {
          features: [
            ...(trackedDoc([lineSketch('skline', 30, 10, 25)]).features as Dict[]),
            bend('sb1', '@skline/line1'),
          ],
        },
        'must cross the panel from edge to edge',
      ],
      [
        'arc',
        {
          features: [
            ...(trackedDoc([lineSketch('skline', 30, -5, 25, { kind: 'arc' })]).features as Dict[]),
            bend('sb1', '@skline/line1'),
          ],
        },
        'straight line',
      ],
      [
        'off the panel plane',
        {
          features: [
            ...(trackedDoc([lineSketch('skline', 30, -5, 25, { plane: '@builtin_plane_top' })]).features as Dict[]),
            bend('sb1', '@skline/line1'),
          ],
        },
        'draw the bend line on a flat panel face',
      ],
    ]
    for (const [label, doc, needle] of cases) {
      const h = new SharedHarness(oc!)
      try {
        const response = h.run(doc)
        const result = row(h, response, 'sb1')
        expect(result.status, label).not.toBe('ok')
        expect(String(result.exception ?? ''), label).toContain(needle)
      } finally {
        h.table.disposeAll()
      }
    }
  }, 240_000)

  it('refuses a line through a hole and a line into an existing bend zone', () => {
    const base = plateDoc(60, 20, 1)
    const face = topFaceQuery(base)
    const circleSketch: Dict = {
      id: 'skc', kind: 'sketch', label: 'Hole', plane: '@builtin_plane_front',
      entities: [{ id: 'c1', kind: 'circle' }],
      initial: { c1: [30, 10, 2] },
      constraints: [{ id: 'c1f', kind: 'fixed', target: { entity: 'c1' } }],
    }
    const holeDoc = {
      features: [
        ...(base.features as Dict[]),
        circleSketch,
        { id: 'cut1', kind: 'extrude', label: 'Hole cut', sketch: '$skc', distance: 2, operation: 'cut' },
        start(face),
        lineSketch('skline', 30),
        bend('sb1', '@skline/line1'),
      ],
    }
    const h = new SharedHarness(oc!)
    try {
      const response = h.run(holeDoc)
      const result = row(h, response, 'sb1')
      expect(result.status).not.toBe('ok')
      expect(String(result.exception ?? '')).toContain('bend zone crosses hole')
    } finally {
      h.table.disposeAll()
    }

    const convert = trackedDoc([])
    const ba = (Math.PI / 2) * (1 + 0.5 * 1)
    const h2 = new SharedHarness(oc!)
    try {
      const response = h2.run({
        features: [
          ...(convert.features as Dict[]),
          lineSketch('skline1', 30),
          bend('sb1', '@skline1/line1', { line_position: 'start' }),
          lineSketch('skline2', 30 - ba),
          bend('sb2', '@skline2/line1', { line_position: 'start' }),
        ],
      })
      expect(row(h2, response, 'sb1'), JSON.stringify(row(h2, response, 'sb1'))).toMatchObject({ status: 'ok' })
      const result = row(h2, response, 'sb2')
      expect(result.status).not.toBe('ok')
      expect(String(result.exception ?? '')).toContain('bend line runs into bend 1')
    } finally {
      h2.table.disposeAll()
    }
  }, 240_000)

  it('uses Convert\'s default radius when radius is empty and bends down with B inner', () => {
    const doc = {
      features: [
        ...(trackedDoc([lineSketch('skline', 30)]).features as Dict[]),
        bend('sb1', '@skline/line1', { direction: 'down', radius: undefined }),
      ],
    }
    const h = new SharedHarness(oc!)
    try {
      const response = h.run(doc)
      expect(row(h, response, 'sb1'), JSON.stringify(row(h, response, 'sb1'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(response)
      expect(sheet.model.bends[0].direction).toBe('down')
      expect(sheet.model.bends[0].inner_radius).toBeCloseTo(1, 6)
      const inner = sheet.model.bends[0].inner_faces[0]
      const innerRow = sheet.roles.face_roles.find((entry) => entry.face === inner)
      expect(innerRow?.role).toBe('b_skin')
      expect(flatSpan(sheet.flat).max).toBeCloseTo(60, 6)
      expect(flatSpan(sheet.flat).min).toBeCloseTo(20, 6)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('refuses a panel too short for the bend strip', () => {
    const doc = {
      features: [
        ...(trackedDoc([lineSketch('skline', 0.5)]).features as Dict[]),
        bend('sb1', '@skline/line1'),
      ],
    }
    const h = new SharedHarness(oc!)
    try {
      const response = h.run(doc)
      const result = row(h, response, 'sb1')
      expect(result.status).not.toBe('ok')
      expect(String(result.exception ?? '')).toContain('the bend needs 1.2 mm on each side of the line')
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('evaluates angle and radius expressions', () => {
    const h = new SharedHarness(oc!)
    try {
      const plain = h.run({
        features: [
          ...(trackedDoc([lineSketch('skline', 30)]).features as Dict[]),
          bend('sb1', '@skline/line1', { angle: 90, radius: 1 }),
        ],
      })
      expect(row(h, plain, 'sb1')).toMatchObject({ status: 'ok' })
      const expr = h.run({
        features: [
          ...(trackedDoc([lineSketch('skline', 30)]).features as Dict[]),
          bend('sb1', '@skline/line1', { angle: '45*2', radius: '0.5+0.5' }),
        ],
      })
      expect(row(h, expr, 'sb1'), JSON.stringify(row(h, expr, 'sb1'))).toMatchObject({ status: 'ok' })
      const a = sheetOf(plain)
      const b = sheetOf(expr)
      expect(b.model.bends[0].bend_angle).toBeCloseTo(a.model.bends[0].bend_angle, 9)
      expect(b.model.bends[0].inner_radius).toBeCloseTo(a.model.bends[0].inner_radius, 9)
      expect(b.flat.area).toBeCloseTo(a.flat.area, 4)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('carries an existing edge flange with the moving side and stays tracked', () => {
    const convert = trackedDoc([])
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const before = {
      features: [...(convert.features as Dict[]), flange('fl1', [edge])],
    }
    const h = new SharedHarness(oc!)
    try {
      const first = h.run(before)
      expect(row(h, first, 'fl1'), JSON.stringify(row(h, first, 'fl1'))).toMatchObject({ status: 'ok' })
      const firstSheet = sheetOf(first)
      expect(firstSheet.model.panels).toHaveLength(2)
      expect(firstSheet.model.bends).toHaveLength(1)

      const second = h.run({
        features: [
          ...(before.features as Dict[]),
          lineSketch('skline', 30),
          bend('sb1', '@skline/line1'),
        ],
      })
      expect(row(h, second, 'sb1'), JSON.stringify(row(h, second, 'sb1'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(second)
      expect(sheet.model.panels).toHaveLength(3)
      expect(sheet.model.bends).toHaveLength(2)
      expect(sheet.flat.area).toBeCloseTo(firstSheet.flat.area, 3)
      expect(flatSpan(sheet.flat).max).toBeCloseTo(flatSpan(firstSheet.flat).max, 5)
      expect(sheet.flat.area).toBeGreaterThan(1200)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('names a frameless planar face by normal only, never by its centroid radius', () => {
    const scope = new DisposeScope()
    try {
      const s = Math.SQRT1_2
      const c: Vec3 = [0, 2 * s, 2 * s]
      const u: Vec3 = [1, 0, 0]
      const v: Vec3 = [0, s, -s]
      const corner = (a: number, b: number): Vec3 => [
        c[0] + a * u[0] + b * v[0],
        c[1] + a * u[1] + b * v[1],
        c[2] + a * u[2] + b * v[2],
      ]
      const face = rectangle(oc!, scope, [corner(5, 3), corner(-5, 3), corner(-5, -3), corner(5, -3)])
      // The plane's normal is (0, s, s), within 0.99 of none of the three
      // test axes, and its centroid is exactly radius 2 from the axis
      // through the origin along x (the edgeDir argument).
      const names = nameSheetPiece(
        oc!, scope, face, 'bend', 'k1', [0, 0, 0],
        { radius: 2, thickness: 1, direction: 'up' }, 'f1',
        [0, 1, 0], [0, 0, 1], [1, 0, 0],
      )
      const minted = [...names.faceNames!.entries()].map(([, uuid]) => uuid)
      expect(minted).toEqual([mintFaceUuid(sheetFacePath('f1', 'flange_side', 'k1|bend_cap'))])
    } finally {
      scope.dispose()
    }
  })

  it('swings a tapped bore on the moving side and leaves the fixed side\'s alone', () => {
    const tapped = (id: string, x: number): Dict[] => [
      {
        id: `sk${id}`, kind: 'sketch', plane: '@builtin_plane_front',
        entities: [{ id: 'p1', kind: 'point' }], initial: { p1: [x, 10] },
        constraints: [{ id: 'c1', kind: 'fixed', target: { entity: 'p1' } }],
      },
      {
        id, kind: 'hole', hole: {
          sketch: `@sk${id}`, diameter: 2.5, depth_mode: 'through_all', target: '@body_ex1',
          thread: { nominal: 3, pitch: 0.5 },
        },
      },
    ]
    const h = new SharedHarness(oc!)
    try {
      const response = h.run(trackedDoc([
        ...tapped('hFixed', 10), ...tapped('hMoving', 50), lineSketch('skline', 30), bend('sb1', '@skline/line1'),
      ]))
      expect(row(h, response, 'sb1'), JSON.stringify(row(h, response, 'sb1'))).toMatchObject({ status: 'ok' })
      const before = (row(h, response, 'hMoving') as unknown as SketchData).thread!.sites[0]
      const moved = (row(h, response, 'sb1') as unknown as SketchData).thread!.sites
      expect(moved).toHaveLength(1)
      expect(moved[0].wall_uuids).toEqual(before.wall_uuids)
      // A square bend turns the axis from the plate's normal into its plane.
      expect(Math.abs(before.axis[2])).toBeCloseTo(1, 9)
      expect(Math.abs(moved[0].axis[0])).toBeCloseTo(1, 9)
      const mesh = (response.bodies as unknown as Record<string, PartResult>).body_ex1.mesh!
      const bore = mesh.face_queries!.findIndex(query => query.includes(constructionUuidToken(before.wall_uuids[0])))
      const wall = mesh.face_data![bore].centroid
      expect(moved[0].center[1]).toBeCloseTo(10, 6)
      expect(moved[0].center[2]).toBeCloseTo(wall[2], 3)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)
})
