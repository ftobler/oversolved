// @vitest-environment node
//
// A body (B-rep) edge or vertex picked as a constraint operand, through the
// real editor command path: the store projects the pick, the authoring probe
// judges the add on the real solver, and the solve afterwards must satisfy the
// authored row with the projection present exactly once. Phase 0 of the
// brep-operand-constraints plan: reproduce the reported break before changing
// anything.
//
// Skips when the OCC build or the Rust sketch solver is absent.
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest'
import type { PartDoc, Mutation, SketchFeature } from '@/types/cad'
import type { EdgeGeometry, VertexGeometry } from '@/kernel/select'
import { runHeadless, emptyDriveDoc, selectHeadless } from '@/drive/headlessOps'
import type { ScriptStep } from '@/drive/scriptRunner'
import { classifyPendingAdd } from '@/kernel/features/constraintProbe'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { useSketchEditorStore, setSketchCallback } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { resetSketchEditorStore } from '@/stores/__tests__/helpers/sketchEditorStoreTestSetup'
import { computeDragMutations } from '@/utils/geometry/dragLogic'
import type { SnapTarget } from '@/utils/geometry/snapDetection'
import { mutationHandlers } from '@/hooks/mutationDispatch'

const oc = occInstalled()
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc && solveBytes

const step = (mutation: Record<string, unknown>): ScriptStep => ({ mutation } as ScriptStep)
const groupSteps = (mutations: readonly Mutation[]): ScriptStep[] =>
  mutations.map(m => step(m as unknown as Record<string, unknown>))

// A 40 x 30 x 10 block: x 0..40, y 0..10, z -30..0. Front (normal +Z) is the
// z = 0 face plane, so the block's front outline edges lie in the sketch plane.
const BOX_STEPS: ScriptStep[] = [
  step({ type: 'add_sketch', featureId: 'sk1', label: 'Box', plane: '@builtin_plane_top' }),
  step({ type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [40, 30], p0Ref: '@builtin_origin', dimensions: true }),
  step({ type: 'add_extrude', featureId: 'ex1', label: 'Box', sketchQuery: '$sk1', distance: 10, operation: 'new' }),
]

function sketchOf(doc: PartDoc | null, id: string): SketchFeature | undefined {
  const feature = doc?.features?.find(candidate => candidate.id === id)
  return feature?.kind === 'sketch' ? feature : undefined
}

/** The solve problem for a sketch, ignoring the plain underconstrained warning
 *  a deliberately free fixture sketch carries. Anything else (a dropped row, an
 *  unresolved projection, an exception) is a real finding. */
function sketchProblem(
  run: Awaited<ReturnType<typeof runHeadless>>,
  id: string,
): { status: string; message?: string } | undefined {
  return run.features.find(problem => problem.id === id && problem.status !== 'underconstrained')
}

interface Picks {
  // A line edge lying in the z = 0 (Front) plane, along +X at y = 0.
  edge: string
  // The block vertex at (0, 0, 0).
  vertex: string
}

async function boxWithFrontPicks(): Promise<{ doc: PartDoc; picks: Picks }> {
  const built = await runHeadless({ doc: emptyDriveDoc(), steps: BOX_STEPS })
  expect(built.ok).toBe(true)
  const doc = built.doc as PartDoc
  const edges = (await selectHeadless(doc, { kind: 'edge' }))!
  const vertexes = (await selectHeadless(doc, { kind: 'vertex' }))!
  const alongX = edges.items.find(item => {
    const g = item.geometry as EdgeGeometry
    return g.start !== undefined && g.end !== undefined
      && Math.abs(g.start[1]) < 1e-6 && Math.abs(g.end[1]) < 1e-6
      && Math.abs(g.start[2]) < 1e-6 && Math.abs(g.end[2]) < 1e-6
      && Math.abs(g.start[0] - g.end[0]) > 1e-6
  })
  const origin = vertexes.items.find(item => {
    const g = item.geometry as VertexGeometry
    return Math.abs(g.point[0]) < 1e-6 && Math.abs(g.point[1]) < 1e-6 && Math.abs(g.point[2]) < 1e-6
  })
  expect(alongX).toBeDefined()
  expect(origin).toBeDefined()
  return { doc, picks: { edge: alongX!.query, vertex: origin!.query } }
}

/** Add a sketch on Front with a free line `l1` and a free point `p1`, solved so
 *  their params are the ones the constraint command reads. */
async function withFrontSketch(doc: PartDoc): Promise<PartDoc> {
  const added = await runHeadless({
    doc,
    steps: [
      step({ type: 'add_sketch', featureId: 'sk2', label: 'Operands', plane: '@builtin_plane_front' }),
      step({ type: 'add_entity', featureId: 'sk2', kind: 'line', params: [2, 2, 12, 6], entityId: 'l1' }),
      step({ type: 'add_entity', featureId: 'sk2', kind: 'point', params: [5, 5], entityId: 'p1' }),
    ],
  })
  expect(added.ok).toBe(true)
  return added.doc as PartDoc
}

function wireStore(doc: PartDoc, batch: (mutations: Mutation[]) => void, single: (m: Mutation) => void): void {
  setSketchCallback('onMutation', single)
  setSketchCallback('onMutationBatch', batch)
  setSketchCallback('getSketch', () => null)
  setSketchCallback('getProjectedSources', () => null)
  setSketchCallback('checkRedundantAdd', pending => {
    const verdict = classifyPendingAdd(doc, pending)
    return verdict === 'redundant' ? true
      : verdict === 'conflict' ? 'conflict'
        : verdict === 'redundant_satisfied' ? 'hold'
          : verdict === 'dropped' ? null : false
  })
  useSketchEditorStore.getState().setActiveFeatureId('sk2')
  useEditorState.setState({
    entityKindMap: {
      'entity:sk2:l1': 'line',
      'entity:sk2:p1': 'point',
      'entity:sk2:c1': 'circle',
      'entity:sk2:a1': 'arc',
    },
  })
}

/** The box plus a through hole on Front and one on Top: a front-parallel circle
 *  rim, a tilted one, plus the box's line edges (one seen end-on by Front). */
async function boxWithHoles(): Promise<{
  doc: PartDoc
  lineEdge: string
  circleEdge: string
  tiltedCircleEdge: string
  endOnEdge: string
  partVertex: string
}> {
  const built = await runHeadless({
    doc: emptyDriveDoc(),
    steps: [
      ...BOX_STEPS,
      step({ type: 'add_sketch', featureId: 'skh', label: 'Front hole', plane: '@builtin_plane_front' }),
      step({ type: 'add_entity', featureId: 'skh', kind: 'circle', params: [20, 5, 3], entityId: 'h1' }),
      step({ type: 'add_constraint', featureId: 'skh', kind: 'diameter', targets: ['entity:skh:h1'], value: 6 }),
      step({ type: 'add_constraint', featureId: 'skh', kind: 'point_distance_x', targets: ['vertex:skh:h1:center', '@builtin_origin'], value: 20 }),
      step({ type: 'add_constraint', featureId: 'skh', kind: 'point_distance_y', targets: ['vertex:skh:h1:center', '@builtin_origin'], value: 5 }),
      step({
        type: 'add_extrude', featureId: 'exh', label: 'Front hole', sketchQuery: '$skh',
        operation: 'cut', termination: 'through_all', direction: 'reverse',
      }),
      step({ type: 'add_sketch', featureId: 'skt', label: 'Top hole', plane: '@builtin_plane_top' }),
      step({ type: 'add_entity', featureId: 'skt', kind: 'circle', params: [10, 10, 3], entityId: 'h2' }),
      step({ type: 'add_constraint', featureId: 'skt', kind: 'diameter', targets: ['entity:skt:h2'], value: 6 }),
      step({ type: 'add_constraint', featureId: 'skt', kind: 'point_distance_x', targets: ['vertex:skt:h2:center', '@builtin_origin'], value: 10 }),
      step({ type: 'add_constraint', featureId: 'skt', kind: 'point_distance_y', targets: ['vertex:skt:h2:center', '@builtin_origin'], value: 10 }),
      step({ type: 'add_extrude', featureId: 'ext', label: 'Top hole', sketchQuery: '$skt', operation: 'cut', termination: 'through_all' }),
    ],
  })
  expect(built.ok).toBe(true)
  const doc = built.doc as PartDoc
  const edges = (await selectHeadless(doc, { kind: 'edge' }))!
  const vertexes = (await selectHeadless(doc, { kind: 'vertex' }))!
  const geometryOf = (query: string) => edges.items.find(item => item.query === query)?.geometry as EdgeGeometry
  const lineEdge = edges.items.find(item => {
    const g = item.geometry as EdgeGeometry
    return g.start !== undefined && g.end !== undefined
      && Math.abs(g.start[1]) < 1e-6 && Math.abs(g.end[1]) < 1e-6
      && Math.abs(g.start[2]) < 1e-6 && Math.abs(g.end[2]) < 1e-6
      && Math.abs(g.start[0] - g.end[0]) > 1e-6
  })
  const circleEdges = edges.items.filter(item => (item.geometry as EdgeGeometry).kind === 'circle')
  const circleEdge = circleEdges.find(item => {
    const g = item.geometry as EdgeGeometry
    return g.axis !== undefined && Math.abs(g.axis[2]) > 0.99 && Math.abs(g.center![2]) < 1e-6
  })
  const tiltedCircleEdge = circleEdges.find(item => {
    const g = item.geometry as EdgeGeometry
    return g.axis !== undefined && Math.abs(g.axis[1]) > 0.99
  })
  const endOnEdge = edges.items.find(item => {
    const g = item.geometry as EdgeGeometry
    return g.start !== undefined && g.end !== undefined
      && Math.abs(g.start[0] - g.end[0]) < 1e-6 && Math.abs(g.start[1] - g.end[1]) < 1e-6
      && Math.abs(g.start[2] - g.end[2]) > 1e-6
  })
  const origin = vertexes.items.find(item => {
    const g = item.geometry as VertexGeometry
    return Math.abs(g.point[0]) < 1e-6 && Math.abs(g.point[1]) < 1e-6 && Math.abs(g.point[2]) < 1e-6
  })
  expect(lineEdge).toBeDefined()
  expect(circleEdge).toBeDefined()
  expect(tiltedCircleEdge).toBeDefined()
  expect(endOnEdge).toBeDefined()
  expect(origin).toBeDefined()
  expect(geometryOf(circleEdge!.query).radius).toBeCloseTo(3, 4)
  return {
    doc,
    lineEdge: lineEdge!.query,
    circleEdge: circleEdge!.query,
    tiltedCircleEdge: tiltedCircleEdge!.query,
    endOnEdge: endOnEdge!.query,
    partVertex: origin!.query,
  }
}

describe.skipIf(!ready)('a body edge or vertex as a constraint operand (real OCC + Rust solver)', () => {
  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
  })
  afterEach(() => {
    resetSketchEditorStore()
  })

  it('authors a parallel between a sketch line and a body line edge', async () => {
    const { doc, picks } = await boxWithFrontPicks()
    const base = await withFrontSketch(doc)

    let group: Mutation[] = []
    wireStore(base, mutations => { group = mutations }, () => { group = [] })
    useSketchEditorStore.getState().toggleNormalSelection('entity:sk2:l1')
    useSketchEditorStore.getState().toggleNormalSelection(picks.edge)
    const reason = useSketchEditorStore.getState().applyConstraint('parallel')
    expect(reason).toBeNull()
    expect(group.map(m => m.type)).toEqual(['add_projected_entity', 'add_constraint'])

    const solved = await runHeadless({ doc: base, steps: groupSteps(group) })
    expect(solved.ok).toBe(true)
    const problem = sketchProblem(solved, 'sk2')
    expect(problem).toBeUndefined()
    const sketch = sketchOf(solved.doc, 'sk2')!
    const projections = (sketch.constraints ?? []).filter(c => c.kind === 'projection')
    expect(projections).toHaveLength(1)
    expect((sketch.constraints ?? []).filter(c => c.kind === 'parallel')).toHaveLength(1)
    const projectionId = String(projections[0].target).replace(/^\$/, '')
    const edge = sketch.initial![projectionId]
    const line = sketch.initial!.l1
    // The projected edge lies along +X, so the free line must have turned
    // parallel to it: the residual the solve left is the direction cross
    // product, and it must be ~0.
    const cross = (line[2] - line[0]) * (edge[3] - edge[1]) - (line[3] - line[1]) * (edge[2] - edge[0])
    expect(Math.abs(cross)).toBeLessThan(1e-6)
  }, 240_000)

  it('a drag released on a body vertex binds the point, and it follows a resized box', async () => {
    const box = await runHeadless({ doc: emptyDriveDoc(), steps: BOX_STEPS })
    expect(box.ok).toBe(true)
    // The front-top-right corner (40, 10, 0) moves when the extrude grows.
    const vertices = (await selectHeadless(box.doc as PartDoc, { kind: 'vertex' }))!
    const corner = vertices.items.find(item => {
      const g = item.geometry as VertexGeometry
      return Math.abs(g.point[0] - 40) < 1e-6 && Math.abs(g.point[1] - 10) < 1e-6
        && Math.abs(g.point[2]) < 1e-6
    })
    expect(corner).toBeDefined()
    const base = await runHeadless({
      doc: box.doc as PartDoc,
      steps: [
        step({ type: 'add_sketch', featureId: 'sk2', label: 'Point', plane: '@builtin_plane_front' }),
        step({ type: 'add_entity', featureId: 'sk2', kind: 'point', params: [5, 5], entityId: 'p1' }),
      ],
    })
    expect(base.ok).toBe(true)

    const drag = {
      type: 'vertex' as const,
      vertexId: 'vertex:sk2:p1:xy',
      featureId: 'sk2',
      entityId: 'p1',
      vertexKey: 'xy',
      startWorld: [5, 5] as [number, number],
      currentWorld: [40, 10] as [number, number],
      startClient: [100, 100] as [number, number],
    }
    const snap: SnapTarget = {
      kind: 'vertex',
      position: [40, 10],
      constraintKind: 'coincident',
      vertexId: corner!.query,
      partSource: { query: corner!.query, role: 'point', kind: 'point' },
    }
    const mutations = computeDragMutations([200, 200], drag, snap, null, {
      newEntityId: () => 'PV',
    })
    expect(mutations.map(m => m.type)).toEqual(['add_projected_entity', 'move_vertex_with_constraint'])

    // The drag commit is two applier writes (the drive rightly refuses the
    // internal move mutation), so apply them the way the sketch store does.
    const doc = structuredClone(base.doc as PartDoc)
    mutationHandlers.add_projected_entity(
      doc, mutations[0] as Extract<Mutation, { type: 'add_projected_entity' }>,
    )
    mutationHandlers.move_vertex_with_constraint(
      doc, mutations[1] as Extract<Mutation, { type: 'move_vertex_with_constraint' }>,
    )
    const solved = await runHeadless({ doc, steps: [] })
    expect(solved.ok).toBe(true)
    expect(sketchProblem(solved, 'sk2')).toBeUndefined()
    const sketch = sketchOf(solved.doc, 'sk2')!
    expect(sketch.initial!.p1[0]).toBeCloseTo(40, 4)
    expect(sketch.initial!.p1[1]).toBeCloseTo(10, 4)

    // The binding is live: resizing the box moves the body vertex, and the
    // point follows it on the next solve.
    const resized = await runHeadless({
      doc: solved.doc as PartDoc,
      steps: [step({ type: 'set_extrude_field', featureId: 'ex1', field: 'distance', value: 20 })],
    })
    expect(resized.ok).toBe(true)
    expect(sketchProblem(resized, 'sk2')).toBeUndefined()
    const after = sketchOf(resized.doc, 'sk2')!
    expect(after.initial!.p1[0]).toBeCloseTo(40, 4)
    expect(after.initial!.p1[1]).toBeCloseTo(20, 4)
  }, 240_000)

  it('authors a coincident between a sketch point and a body line edge', async () => {
    const { doc, picks } = await boxWithFrontPicks()
    const base = await withFrontSketch(doc)

    let group: Mutation[] = []
    wireStore(base, mutations => { group = mutations }, () => { group = [] })
    useSketchEditorStore.getState().toggleNormalSelection('vertex:sk2:p1:xy')
    useSketchEditorStore.getState().toggleNormalSelection(picks.edge)
    const reason = useSketchEditorStore.getState().applyConstraint('coincident')
    expect(reason).toBeNull()
    expect(group.map(m => m.type)).toEqual(['add_projected_entity', 'add_constraint'])

    const solved = await runHeadless({ doc: base, steps: groupSteps(group) })
    expect(solved.ok).toBe(true)
    expect(sketchProblem(solved, 'sk2')).toBeUndefined()
    const sketch = sketchOf(solved.doc, 'sk2')!
    const projections = (sketch.constraints ?? []).filter(c => c.kind === 'projection')
    expect(projections).toHaveLength(1)
    const projectionId = String(projections[0].target).replace(/^\$/, '')
    const edge = sketch.initial![projectionId]
    const point = sketch.initial!.p1
    // Point on the line through the projected edge: the perpendicular distance
    // is the solve's residual for the row, and it must be ~0.
    const dx = edge[2] - edge[0]
    const dy = edge[3] - edge[1]
    const distance = Math.abs((point[0] - edge[0]) * dy - (point[1] - edge[1]) * dx) / Math.hypot(dx, dy)
    expect(distance).toBeLessThan(1e-6)
  }, 240_000)

  it('every usable cell authors a row the solve satisfies', async () => {
    const world = await boxWithHoles()
    const facts = {
      [world.circleEdge]: { kind: 'circle', degenerate: false },
      [world.tiltedCircleEdge]: { kind: 'ellipse', degenerate: false },
      [world.endOnEdge]: { kind: 'line', degenerate: true },
    }

    const author = async (
      sketchSteps: ScriptStep[], kind: string, picks: readonly string[],
    ): Promise<{
      reason: string | null
      group: Mutation[]
      doc: PartDoc
    }> => {
      const withSketch = await runHeadless({ doc: structuredClone(world.doc), steps: sketchSteps })
      expect(withSketch.ok).toBe(true)
      let group: Mutation[] = []
      wireStore(withSketch.doc as PartDoc, mutations => { group = mutations }, () => {})
      setSketchCallback('resolveProjectedEdge', (query: string) => facts[query] ?? { kind: 'line', degenerate: false })
      useSketchEditorStore.getState().clearNormalSelection()
      for (const pick of picks) useSketchEditorStore.getState().toggleNormalSelection(pick)
      const reason = useSketchEditorStore.getState().applyConstraint(kind)
      return { reason, group, doc: withSketch.doc as PartDoc }
    }

    const solve = async (cell: Awaited<ReturnType<typeof author>>) => {
      expect(cell.reason).toBeNull()
      expect(cell.group.map(m => m.type)).toEqual(['add_projected_entity', 'add_constraint'])
      const solved = await runHeadless({ doc: cell.doc, steps: groupSteps(cell.group) })
      expect(solved.ok).toBe(true)
      expect(sketchProblem(solved, 'sk2')).toBeUndefined()
      return sketchOf(solved.doc, 'sk2')!
    }
    const lineSketch = (params: [number, number, number, number]): ScriptStep[] => [
      step({ type: 'add_sketch', featureId: 'sk2', label: 'Ops', plane: '@builtin_plane_front' }),
      step({ type: 'add_entity', featureId: 'sk2', kind: 'line', params, entityId: 'l1' }),
    ]
    const entitySketch = (kind: string, params: number[]): ScriptStep[] => [
      step({ type: 'add_sketch', featureId: 'sk2', label: 'Ops', plane: '@builtin_plane_front' }),
      step({ type: 'add_entity', featureId: 'sk2', kind, params, entityId: kind === 'circle' ? 'c1' : 'a1' }),
    ]
    const pointSketch: ScriptStep[] = [
      step({ type: 'add_sketch', featureId: 'sk2', label: 'Ops', plane: '@builtin_plane_front' }),
      step({ type: 'add_entity', featureId: 'sk2', kind: 'point', params: [5, 5], entityId: 'p1' }),
    ]

    const equalLine = await solve(await author(
      lineSketch([2, 2, 12, 8]), 'equal_length', ['entity:sk2:l1', world.lineEdge],
    ))
    const l = equalLine.initial!.l1
    expect(Math.hypot(l[2] - l[0], l[3] - l[1])).toBeCloseTo(40, 4)

    const normal = await solve(await author(
      lineSketch([2, 2, 12, 8]), 'normal', ['entity:sk2:l1', world.lineEdge],
    ))
    const n = normal.initial!.l1
    // The body edge runs along +X, so the normal line is vertical.
    expect(Math.abs(n[2] - n[0])).toBeLessThan(1e-4)

    const concentric = await solve(await author(
      entitySketch('circle', [10, 10, 2]), 'concentric', ['entity:sk2:c1', world.circleEdge],
    ))
    expect(concentric.initial!.c1[0]).toBeCloseTo(20, 4)
    expect(concentric.initial!.c1[1]).toBeCloseTo(5, 4)

    const equalArc = await solve(await author(
      entitySketch('arc', [0, 0, 2, 0, 90]), 'equal_length', ['entity:sk2:a1', world.circleEdge],
    ))
    expect(equalArc.initial!.a1[2]).toBeCloseTo(3, 4)

    const tangent = await solve(await author(
      lineSketch([0, 10, 40, 10]), 'tangent', ['entity:sk2:l1', world.circleEdge],
    ))
    const t = tangent.initial!.l1
    const distance = Math.abs((20 - t[0]) * (t[3] - t[1]) - (5 - t[1]) * (t[2] - t[0]))
      / Math.hypot(t[2] - t[0], t[3] - t[1])
    expect(distance).toBeCloseTo(3, 4)

    const midpoint = await solve(await author(
      pointSketch, 'midpoint', ['vertex:sk2:p1:xy', world.lineEdge],
    ))
    expect(midpoint.initial!.p1[0]).toBeCloseTo(20, 4)
    expect(midpoint.initial!.p1[1]).toBeCloseTo(0, 4)

    const midVertex = await solve(await author(
      lineSketch([10, 10, 20, 10]), 'midpoint', [world.partVertex, 'entity:sk2:l1'],
    ))
    const mv = midVertex.initial!.l1
    expect((mv[0] + mv[2]) / 2).toBeCloseTo(0, 4)
    expect((mv[1] + mv[3]) / 2).toBeCloseTo(0, 4)

    const colinear = await solve(await author(
      pointSketch, 'colinear', ['vertex:sk2:p1:xy', world.lineEdge],
    ))
    expect(colinear.initial!.p1[1]).toBeCloseTo(0, 4)

    const horizontal = await solve(await author(
      pointSketch, 'horizontal', ['vertex:sk2:p1:xy', world.partVertex],
    ))
    expect(horizontal.initial!.p1[1]).toBeCloseTo(0, 4)

    const coincident = await solve(await author(
      pointSketch, 'coincident', ['vertex:sk2:p1:xy', world.partVertex],
    ))
    expect(coincident.initial!.p1[0]).toBeCloseTo(0, 4)
    expect(coincident.initial!.p1[1]).toBeCloseTo(0, 4)
  }, 480_000)

  it('refuses an end-on line, a tilted circle for equal, and a lone body edge', async () => {
    const world = await boxWithHoles()
    const facts = {
      [world.circleEdge]: { kind: 'circle', degenerate: false },
      [world.tiltedCircleEdge]: { kind: 'ellipse', degenerate: false },
      [world.endOnEdge]: { kind: 'line', degenerate: true },
    }
    const author = async (kind: string, picks: readonly string[]) => {
      const withSketch = await runHeadless({
        doc: structuredClone(world.doc),
        steps: [
          step({ type: 'add_sketch', featureId: 'sk2', label: 'Ops', plane: '@builtin_plane_front' }),
          step({ type: 'add_entity', featureId: 'sk2', kind: 'line', params: [2, 2, 12, 8], entityId: 'l1' }),
          step({ type: 'add_entity', featureId: 'sk2', kind: 'circle', params: [10, 10, 2], entityId: 'c1' }),
        ],
      })
      expect(withSketch.ok).toBe(true)
      const batch = vi.fn<() => void>()
      wireStore(withSketch.doc as PartDoc, () => {}, () => {})
      setSketchCallback('onMutationBatch', batch)
      setSketchCallback('resolveProjectedEdge', (query: string) => facts[query] ?? { kind: 'line', degenerate: false })
      useSketchEditorStore.getState().clearNormalSelection()
      for (const pick of picks) useSketchEditorStore.getState().toggleNormalSelection(pick)
      const reason = useSketchEditorStore.getState().applyConstraint(kind)
      return { reason, batch }
    }
    const endOn = await author('parallel', ['entity:sk2:l1', world.endOnEdge])
    expect(endOn.reason).toMatch(/end-on/)
    expect(endOn.batch).not.toHaveBeenCalled()
    const tilted = await author('equal_length', ['entity:sk2:c1', world.tiltedCircleEdge])
    expect(tilted.reason).toMatch(/ellipse/)
    expect(tilted.batch).not.toHaveBeenCalled()
    const lone = await author('horizontal', [world.lineEdge])
    expect(lone.reason).toMatch(/nothing to move/)
    expect(lone.batch).not.toHaveBeenCalled()
  }, 240_000)
})
