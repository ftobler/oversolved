// @vitest-environment jsdom
/**
 * `applySolveResult` rebuilds every feature result into a fixed shape at the
 * worker -> store seam, so a field it forgets to copy is invisible to the whole
 * UI no matter how correct the kernel was. `body_ids` and `value` were both
 * being dropped, and both have a consumer in the feature tree: the
 * split-sibling mesh-error check fell back to `body_id` alone, and a variable's
 * inline `name = 100` never rendered.
 *
 * This is the seam, not the tree: the sidebar tests write raw solver shapes
 * straight into the store and so cannot catch a drop here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const { mockSolveLocally } = vi.hoisted(() => ({ mockSolveLocally: vi.fn() }))

vi.mock('@/kernel/worker/solverClient', () => ({ solveViaWorker: mockSolveLocally, cancelSolver: vi.fn() }))
vi.mock('@/utils/geometry/geometryMapping', () => ({ unflattenGeometry: vi.fn().mockReturnValue({}) }))
vi.mock('@/stores/solverStore', () => ({
  useSolverStore: { getState: () => ({ setIsSolving: vi.fn(), setOnCancelSolve: vi.fn(), onCancelSolve: null }) },
}))

import { useSolver } from '@/hooks/useSolver'
import type { PartDoc, PartResult } from '@/types/cad'

function makeDoc(): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [
      { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', initial: {} },
      { id: 'ex1', kind: 'extrude', extrude: { profile: 'sk1', distance: 10 } },
      { id: 'v1', kind: 'variable', variable: { expression: '40+60' } },
    ] as PartDoc['features'],
  }
}

function setupHook() {
  const docRef = { current: makeDoc() }
  const { result } = renderHook(() =>
    useSolver(undefined, {}, docRef, vi.fn()),
  )
  return result
}

async function solveWith(result: ReturnType<typeof setupHook>, featureResults: Record<string, unknown>) {
  mockSolveLocally.mockResolvedValue({
    solve_ms: 0,
    result: featureResults,
    bodies: {} as Record<string, PartResult>,
    _build_state: null,
  })
  await act(async () => { await result.current.reSolve(makeDoc()) })
}

describe('applySolveResult -- fields the feature tree reads', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('keeps every body a feature made, not just the first', async () => {
    const result = setupHook()
    await solveWith(result, { ex1: { status: 'ok', body_id: 'body_ex1', body_ids: ['body_ex1', 'body_ex1_1'] } })
    expect(result.current.solveResults['ex1'].body_ids).toEqual(['body_ex1', 'body_ex1_1'])
  })

  it('keeps the solved value of a variable', async () => {
    const result = setupHook()
    await solveWith(result, { v1: { status: 'ok', value: 100 } })
    expect(result.current.solveResults['v1'].value).toBe(100)
  })

  it('omits both when the result carries neither', async () => {
    const result = setupHook()
    await solveWith(result, { ex1: { status: 'ok', body_id: 'body_ex1' } })
    expect(result.current.solveResults['ex1'].body_ids).toBeUndefined()
    expect(result.current.solveResults['ex1'].value).toBeUndefined()
  })

  it('keeps an underconstrained sketch warning and its DOF', async () => {
    // This row is what featureFailure reads to paint the yellow tree mark: if
    // the seam drops it the app shows nothing while the MCP reply shows yellow.
    // The degenerate list rides the same row: the card's brief count line reads
    // it, so only this test can catch a drop.
    const result = setupHook()
    const warning = 'Underconstrained: 4 degrees of freedom. Free: l1, l2, l3, l4.'
    const degenerate = [{ id: 'e1', reason: 'line start and end are 0 apart' }]
    await solveWith(result, {
      sk1: {
        status: 'underconstrained', geometry: {}, solver_warning: warning, dof: 4,
        degenerate_entities: degenerate,
      },
    })
    expect(result.current.solveResults['sk1'].solver_warning).toBe(warning)
    expect(result.current.solveResults['sk1'].dof).toBe(4)
    expect(result.current.solveResults['sk1'].degenerate_entities).toEqual(degenerate)
  })

  it('keeps an at-extreme warning and the constraint mark', async () => {
    // Same seam, second verdict: an axis distance at an arc's extreme is a
    // warning row, and the mark on the authored constraint is what paints the
    // dimension label. Dropping either here leaves the app clean while the MCP
    // reply warns.
    const result = setupHook()
    await solveWith(result, {
      sk1: {
        status: 'underconstrained',
        geometry: {},
        solver_warning: 'x distance 2 equals the radius of arc 2, so it only repeats the radius and cannot hold the angle; line 3 can still turn. Make the line vertical.',
        constraints: {
          c1: {
            render: { kind: 'dim_linear', p1: [0, 0], p2: [2, 0], normal: [0, 1], value: 2, dimKind: 'point_distance_x' },
            residual: 0,
            superfluous: true,
            at_extreme: true,
          },
        },
      },
    })
    expect(result.current.solveResults.sk1.solver_warning).toContain('equals the radius of arc 2')
    expect(result.current.solveResults.sk1.constraints?.c1).toMatchObject({ at_extreme: true })
  })

  it('keeps the per-pick lists the pick chips mark', async () => {
    // PickField strikes through `unresolved_*` and reddens `failed_*`; dropped
    // here, a partial fillet showed a healthy chip in the app while every
    // widget test (which writes the store directly) passed.
    const result = setupHook()
    await solveWith(result, {
      ex1: {
        status: 'partial', body_id: 'body_ex1',
        unresolved_edges: ['?1;e'], failed_edges: ['?2;e'],
        unresolved_faces: ['?3;f'], failed_faces: ['?4;f'],
      },
    })
    expect(result.current.solveResults.ex1).toMatchObject({
      unresolved_edges: ['?1;e'], failed_edges: ['?2;e'],
      unresolved_faces: ['?3;f'], failed_faces: ['?4;f'],
    })
  })

  it('keeps the warnings a successful solve carries', async () => {
    // `solver_warning` rides an 'ok' result (an up-to with no usable target that
    // built nothing, a boolean that changed nothing); it is the only trace of
    // that soft failure, so the feature status reads it.
    const result = setupHook()
    await solveWith(result, {
      ex1: { status: 'ok', body_id: 'body_ex1', solver_warning: 'up_to has no target; nothing was built', mesh_warning: 'no shape' },
    })
    expect(result.current.solveResults.ex1).toMatchObject({ solver_warning: 'up_to has no target; nothing was built', mesh_warning: 'no shape' })
  })

  it('keeps the sheet deductions the feature form shows', async () => {
    // The sheet transaction writes the recognized thickness and the radius the
    // feature used onto its result; dropped here, both read as deduced with no
    // number in the Convert and edge flange forms.
    const result = setupHook()
    await solveWith(result, {
      sm1: { status: 'ok', body_id: 'body_ex1', thickness: 2, bend_radius: 3 },
    })
    expect(result.current.solveResults.sm1).toMatchObject({ thickness: 2, bend_radius: 3 })
  })

  it('keeps a sheet recognition note, which the tree marks yellow', async () => {
    // The sheet transaction writes this beside `solver_note`; the tree's mark
    // reads it, so this seam must carry it.
    const result = setupHook()
    const note = 'a countersink was machined after forming; the flat uses its through loop'
    await solveWith(result, { h1: { status: 'ok', body_id: 'body_ex1', solver_note: note, sheet_note: note } })
    expect(result.current.solveResults.h1.sheet_note).toBe(note)
  })

  it('keeps an informational solver note, even though the tree does not mark it', async () => {
    // A tangent-chain note describes geometry the solve did build. It is
    // dropped here only if this seam forgets it; featureFailure ignores it.
    const result = setupHook()
    await solveWith(result, {
      ex1: { status: 'ok', body_id: 'body_ex1', solver_note: 'fillet: the picked edges continue along the tangent chain' },
    })
    expect(result.current.solveResults.ex1.solver_note)
      .toBe('fillet: the picked edges continue along the tangent chain')
  })

  it('keeps a hole\'s cosmetic thread, which the viewport shades', async () => {
    // Dropped here, the thread never reached the viewport: the old display
    // helix and the bore shading both showed nothing in the app while every
    // kernel and viewport unit test passed.
    const result = setupHook()
    const thread = {
      sites: [{
        mark: { type: 'thread', nominal: 6, pitch: 1 },
        center: [0, 0, 0], axis: [0, 1, 0], radius: 2.5, length: 15, external: false, wall_uuids: ['u_bore'],
      }],
    }
    await solveWith(result, { ex1: { status: 'ok', body_id: 'body_ex1', thread } })
    expect(result.current.solveResults.ex1.thread).toEqual(thread)
  })

  it('keeps an edge flange\'s picked-edge start markers for the open editor', async () => {
    const result = setupHook()
    const edgeStarts = [[46, 40, 0]] as [number, number, number][]
    await solveWith(result, { fl1: { status: 'ok', body_id: 'body_ex1', edge_starts: edgeStarts } })
    expect(result.current.solveResults.fl1.edge_starts).toEqual(edgeStarts)
  })

  it('keeps the resolved revolve axis for the viewport guide', async () => {
    const result = setupHook()
    const origin = [0, 0, 0]
    const direction = [0, 1, 0]
    await solveWith(result, {
      rv1: {
        status: 'ok', body_id: 'body_rv1', body_ids: ['body_rv1'],
        resolved_axis_origin: origin, resolved_axis_direction: direction,
      },
    })
    expect(result.current.solveResults.rv1.resolved_axis_origin).toEqual(origin)
    expect(result.current.solveResults.rv1.resolved_axis_direction).toEqual(direction)
  })

  it('omits the resolved revolve axis when the result carries neither', async () => {
    const result = setupHook()
    await solveWith(result, { rv1: { status: 'ok', body_id: 'body_rv1' } })
    expect(result.current.solveResults.rv1.resolved_axis_origin).toBeUndefined()
    expect(result.current.solveResults.rv1.resolved_axis_direction).toBeUndefined()
  })

  it('keeps per-entity constraint status, defaulting a missing one', async () => {
    const result = setupHook()
    await solveWith(result, {
      sk1: { status: 'ok', geometry: {}, features: { e1: { status: 'fully_constrained' }, e2: {} } },
    })
    expect(result.current.solveResults.sk1.features).toEqual({
      e1: 'fully_constrained',
      e2: 'underconstrained',
    })
  })

  it('carries the unresolved projections the cleanup command reads', async () => {
    const result = setupHook()
    await solveWith(result, {
      sk1: { status: 'ok', geometry: {}, projection_errors: ['entity:sk1:p1'] },
    })
    expect(result.current.solveResults.sk1.projection_errors).toEqual(['entity:sk1:p1'])
  })

  it('carries the dropped constraints the editor tiles and the cleanup read', async () => {
    const result = setupHook()
    const dropped = [{ id: 'c_dead', kind: 'coincident', reason: 'stale reference' }]
    await solveWith(result, { sk1: { status: 'ok', geometry: {}, dropped_constraints: dropped } })
    expect(result.current.solveResults.sk1.dropped_constraints).toEqual(dropped)
  })

  it('builds a plane result with the world transform its orientations derive from', async () => {
    const result = setupHook()
    await solveWith(result, {
      pl1: {
        status: 'ok',
        plane: { origin: [1, 2, 3], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1] },
      },
    })
    expect(result.current.solveResults.pl1.plane_transform).toEqual({
      rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      origin: [1, 2, 3],
    })
    expect(result.current.solveResults.pl1.plane?.origin).toEqual([1, 2, 3])
  })
})
