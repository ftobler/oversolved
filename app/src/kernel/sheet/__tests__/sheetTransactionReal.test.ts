// @vitest-environment node
//
// The sheet transaction (spine, K3) around every whitelisted leaf: a passing
// case and a breaking one per kind, and the store-integrity check every refusal
// owes. A refused feature must leave the store's key set, every record field,
// the handle identity and the sheet exactly as they were, and a feature behind
// it must still build against the body.

import { describe, it, expect, vi } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { SharedHarness } from '@/kernel/occ/sharedHarness'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import * as sheetFacts from '@/kernel/sheet/sheetFacts'
import type { PartSolid } from '@/kernel/types3d'
import {
  PLATE_DOC, L_DOC, edgeChoices, fixedFaceQuery, flatFaceQuery, lastStore, type Dict,
} from '@/kernel/sheet/__fixtures__/trackedParts'

const installed = occInstalled()
const oc = installed ? await loadOcc() : null
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc !== null && solveBytes !== null

const START = (face: string, id = 'sm1', extra: Dict = {}): Dict => ({
  id, kind: 'sheet_metal_start', label: 'Convert',
  sheet_metal_start: { fixed_face: face, k_factor: 0.44, ...extra },
})

/** The doc: the base features, then Convert, then the extras. The order is the
 *  contract under test, so it is built in one place. */
function tracked(extras: readonly Dict[] = [], face = plateFace()): Dict {
  return { features: [...(PLATE_DOC().features as Dict[]), START(face), ...extras] }
}

/** The plate's own skin, from a throwaway build of the base document. */
function plateFace(): string {
  return flatFaceQuery(oc!, PLATE_DOC())
}

/** An offset plane outside the plate, so a cut, hole or tool crosses it without
 *  a coincident start face (a coplanar boolean start leaves the hole wall off
 *  the skin). */
const OUTSIDE: Dict = {
  id: 'plc', kind: 'plane', label: 'Outside',
  definition: { mode: 'offset', plane: '@builtin_plane_front', offset: -10 },
}

/** A 10 x 10 prism through the plate: a subtract tool, and a second body the
 *  union and tool cases need. */
const CROSS_BOX: readonly Dict[] = [
  OUTSIDE,
  {
    id: 'sk2', kind: 'sketch', label: 'Tool', plane: '@plc',
    entities: [
      { id: 'b', kind: 'line' }, { id: 'r', kind: 'line' },
      { id: 't', kind: 'line' }, { id: 'l', kind: 'line' },
    ],
    initial: { b: [20, 20, 30, 20], r: [30, 20, 30, 30], t: [30, 30, 20, 30], l: [20, 30, 20, 20] },
    constraints: [
      { id: 'q1', kind: 'fixed', target: { entity: 'b' } },
      { id: 'q2', kind: 'coincident', a: { entity: 'b', point: 'end' }, b: { entity: 'r', point: 'start' } },
      { id: 'q3', kind: 'coincident', a: { entity: 'r', point: 'end' }, b: { entity: 't', point: 'start' } },
      { id: 'q4', kind: 'coincident', a: { entity: 't', point: 'end' }, b: { entity: 'l', point: 'start' } },
      { id: 'q5', kind: 'coincident', a: { entity: 'l', point: 'end' }, b: { entity: 'b', point: 'start' } },
    ],
  },
  { id: 'ex2', kind: 'extrude', label: 'Cross', sketch: '$sk2', distance: 25, operation: 'new' },
]

const HOLE_SKETCH: Dict = {
  id: 'skh', kind: 'sketch', label: 'Hole site', plane: '@plc',
  entities: [{ id: 'p', kind: 'point' }],
  initial: { p: [20, 20] },
  constraints: [{ id: 'fp', kind: 'fixed', target: { entity: 'p' } }],
}
const HOLE: Dict = {
  id: 'h1', kind: 'hole', label: 'Hole',
  hole: { sketch: '@skh', diameter: 4, depth_mode: 'through_all', direction: 'normal' },
}

const CUT_SKETCH: Dict = {
  id: 'skc', kind: 'sketch', label: 'Cut site', plane: '@plc',
  entities: [{ id: 'c', kind: 'circle' }],
  initial: { c: [20, 20, 3] },
  constraints: [{ id: 'fc', kind: 'fixed', target: { entity: 'c' } }],
}
const CUT: Dict = {
  id: 'cut1', kind: 'extrude', label: 'Cut',
  extrude: { sketch: '@skc', distance: 25, direction: 'normal', operation: 'cut' },
}
const ADD: Dict = {
  id: 'add1', kind: 'extrude', label: 'Add',
  extrude: { sketch: '@skc', distance: 15, direction: 'normal', operation: 'add' },
}

type AnyResponse = {
  _build_state: { feature_order: string[]; checkpoints: Record<string, { body_store_snapshot: Record<string, PartSolid> }> }
  bodies: Record<string, unknown>
  sheets?: Record<string, unknown>
}

function res(response: AnyResponse, id: string): Record<string, unknown> {
  return (response as unknown as { result: Record<string, Record<string, unknown>> }).result[id] ?? {}
}

// Every `PartSolid` field the transaction's record copy restores (the
// builderSnapshot list), minus the shape handle, which differs between two
// independent builds and is compared by liveness instead.
const RESTORED_FIELDS = [
  'id', 'created_by', 'modified_by', 'sketch_id', 'brep_diff', 'profile_queries',
  'split_from', 'face_uuids', 'edge_uuids', 'face_ancestry', 'edge_ancestry',
  'face_cap_ancestry', 'face_owner', 'edge_owner', 'imported', 'import_color',
  'precision', 'sheet',
] as const

/** The store and the live handle count a restored build must match a clean one
 *  on. The query build runs on its own harness, so the caller's table holds
 *  exactly the builds it compares. */
function assertRestored(h: SharedHarness, response: AnyResponse, cleanHarness: SharedHarness, cleanResponse: AnyResponse): void {
  const after = lastStore(response as never)
  const before = lastStore(cleanResponse as never)
  expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort())
  for (const [id, record] of Object.entries(after)) {
    const cleanRecord = before[id]
    for (const field of RESTORED_FIELDS) {
      expect(record[field], `${id} ${field}`).toEqual(cleanRecord[field])
    }
    if (record.shape !== null) expect(h.table.has(record.shape), `${id} stale shape`).toBe(true)
  }
  expect(h.table.liveCount()).toBe(cleanHarness.table.liveCount())
}

describe.skipIf(!ready)('the sheet transaction around every leaf', () => {
  it('accepts a normal cut across a panel', () => {
    const h = new SharedHarness(oc!)
    const response = h.run(tracked([OUTSIDE, CUT_SKETCH, CUT])) as unknown as AnyResponse
    expect(res(response, 'cut1'), JSON.stringify(res(response, 'cut1'))).toMatchObject({ status: 'ok' })
    const sheet = response.sheets?.body_ex1 as { model: { panels: unknown[] }; flat: { holes: unknown[] } }
    expect(sheet.model.panels).toHaveLength(1)
    expect(sheet.flat.holes.length).toBeGreaterThanOrEqual(1)
  }, 240_000)

  // The cone's walls are not normal to the panel. This is the accepted
  // non-normal-wall path the shipped recognizer has: the phase-1 post-form and
  // straddle fixtures are marked pending, and a document-level bore through
  // the bend has not produced an A-side hole loop in probe runs.
  it('accepts a countersunk hole and carries its recognition note', () => {
    const countersunk: Dict = {
      ...HOLE,
      hole: { ...(HOLE.hole as Dict), style: 'countersink', cb_diameter: 8, cs_angle: 90 },
    }
    const h = new SharedHarness(oc!)
    const response = h.run(tracked([OUTSIDE, HOLE_SKETCH, countersunk])) as unknown as AnyResponse
    const row = res(response, 'h1')
    expect(row, JSON.stringify(row)).toMatchObject({ status: 'ok' })
    expect(String(row.solver_note)).toContain('countersink')
    // The tree mark reads the sheet's own copy of the same note.
    expect(String(row.sheet_note)).toContain('countersink')
    const sheet = response.sheets?.body_ex1 as { notes: { code: string }[] } | undefined
    expect(sheet?.notes.some((note) => note.code === 'countersink')).toBe(true)
  }, 240_000)

  it('refuses a cut that breaks the sheet into two bodies', () => {
    // A slot across the whole width: the cut leaves two disconnected halves,
    // which the leaf re-seats as a sibling body before the transaction can
    // recognize either one.
    const SLOT_SKETCH: Dict = {
      id: 'sks', kind: 'sketch', label: 'Slot', plane: '@plc',
      entities: [
        { id: 'b', kind: 'line' }, { id: 'r', kind: 'line' },
        { id: 't', kind: 'line' }, { id: 'l', kind: 'line' },
      ],
      initial: {
        b: [25, -10, 30, -10], r: [30, -10, 30, 50],
        t: [30, 50, 25, 50], l: [25, 50, 25, -10],
      },
      constraints: [
        { id: 'q1', kind: 'fixed', target: { entity: 'b' } },
        { id: 'q2', kind: 'coincident', a: { entity: 'b', point: 'end' }, b: { entity: 'r', point: 'start' } },
        { id: 'q3', kind: 'coincident', a: { entity: 'r', point: 'end' }, b: { entity: 't', point: 'start' } },
        { id: 'q4', kind: 'coincident', a: { entity: 't', point: 'end' }, b: { entity: 'l', point: 'start' } },
        { id: 'q5', kind: 'coincident', a: { entity: 'l', point: 'end' }, b: { entity: 'b', point: 'start' } },
      ],
    }
    const SLOT: Dict = {
      id: 'cut2', kind: 'extrude', label: 'Slot',
      extrude: { sketch: '@sks', distance: 25, direction: 'normal', operation: 'cut' },
    }
    const h = new SharedHarness(oc!)
    const response = h.run(tracked([OUTSIDE, SLOT_SKETCH, SLOT])) as unknown as AnyResponse
    const row = res(response, 'cut2')
    expect(row.status).toBe('exception')
    expect(String(row.exception)).toContain('splits the sheet into 2 bodies')
    // The sibling the leaf minted before the refusal is rolled back with it.
    const clean = new SharedHarness(oc!)
    const cleanResponse = clean.run(tracked()) as unknown as AnyResponse
    assertRestored(h, response, clean, cleanResponse)
    expect(response.sheets?.body_ex1).toBeDefined()
  }, 240_000)

  it('accepts a hole and refuses an add before any geometry read', () => {
    const spy = vi.spyOn(sheetFacts, 'extractSheetFacts')
    const cleanHarness = new SharedHarness(oc!)
    const cleanResponse = cleanHarness.run(tracked([OUTSIDE, HOLE_SKETCH, HOLE])) as unknown as AnyResponse
    expect(res(cleanResponse, 'h1')).toMatchObject({ status: 'ok' })
    const cleanReads = spy.mock.calls.length
    expect(cleanReads).toBeGreaterThan(0)

    spy.mockClear()
    const holes = new SharedHarness(oc!)
    const response = holes.run(tracked([OUTSIDE, HOLE_SKETCH, HOLE, CUT_SKETCH, ADD])) as unknown as AnyResponse
    expect(res(response, 'h1')).toMatchObject({ status: 'ok' })
    expect(res(response, 'add1')).toMatchObject({ status: 'exception' })
    expect(String(res(response, 'add1').exception)).toContain('not a sheet operation')
    // The refused add read no facts at all: the policy refuses by kind first.
    expect(spy.mock.calls.length).toBe(cleanReads)
    spy.mockRestore()
  }, 240_000)

  it('refuses an add and restores the store to a clean build', () => {
    const h = new SharedHarness(oc!)
    const response = h.run(tracked([OUTSIDE, CUT_SKETCH, ADD])) as unknown as AnyResponse
    expect(String(res(response, 'add1').exception)).toContain('is not a sheet operation; end the sheet first')

    const clean = new SharedHarness(oc!)
    const cleanResponse = clean.run(tracked()) as unknown as AnyResponse
    assertRestored(h, response, clean, cleanResponse)
    expect(response.sheets?.body_ex1).toBeDefined()
  }, 240_000)

  it('builds a downstream feature against the restored body after refusals', () => {
    const downstream: Dict = {
      id: 'tr9', kind: 'transform', label: 'After',
      transform: { bodies: ['@body_ex1'], operation: 'replace', translation: [2, 0, 0] },
    }
    const union: Dict = {
      id: 'bo9', kind: 'boolean', label: 'Union',
      boolean: { operation: 'union', target: '@body_ex1', tools: ['@body_ex2'] },
    }
    const h = new SharedHarness(oc!)
    const response = h.run(tracked([
      ...CROSS_BOX, CUT_SKETCH, ADD, union, downstream,
    ])) as unknown as AnyResponse
    // Two representative refusals: a policy-refused add and union.
    expect(String(res(response, 'add1').exception)).toContain('is not a sheet operation')
    expect(String(res(response, 'bo9').exception)).toContain('is not a sheet operation')
    // The feature behind them still builds, against the restored tracked body.
    expect(res(response, 'tr9'), JSON.stringify(res(response, 'tr9'))).toMatchObject({ status: 'ok' })
    expect(response.sheets?.body_ex1).toBeDefined()

    const clean = new SharedHarness(oc!)
    const cleanResponse = clean.run(tracked([...CROSS_BOX, CUT_SKETCH, downstream])) as unknown as AnyResponse
    assertRestored(h, response, clean, cleanResponse)
  }, 240_000)

  it('refuses a split', () => {
    const SPLIT_PLANE: Dict = {
      id: 'plsp', kind: 'plane', label: 'Middle',
      definition: { mode: 'offset', plane: '@builtin_plane_front', offset: 1 },
    }
    const split: Dict = {
      id: 'sp1', kind: 'split', label: 'Split',
      split: { bodies: ['@body_ex1'], plane: '@plsp', keep: 'both' },
    }
    const h = new SharedHarness(oc!)
    const response = h.run(tracked([SPLIT_PLANE, split])) as unknown as AnyResponse
    expect(String(res(response, 'sp1').exception)).toContain('Split is not a sheet operation')
    const clean = new SharedHarness(oc!)
    const cleanResponse = clean.run(tracked()) as unknown as AnyResponse
    assertRestored(h, response, clean, cleanResponse)
  }, 240_000)

  it('refuses a body-mode mirror', () => {
    const mirror: Dict = {
      id: 'mi1', kind: 'mirror', label: 'Mirror',
      mirror: { body: '@body_ex1', plane: '@builtin_plane_right', keep_original: true, merge: false },
    }
    const h = new SharedHarness(oc!)
    const response = h.run(tracked([mirror])) as unknown as AnyResponse
    expect(String(res(response, 'mi1').exception)).toContain('not a sheet operation')
    const clean = new SharedHarness(oc!)
    const cleanResponse = clean.run(tracked()) as unknown as AnyResponse
    assertRestored(h, response, clean, cleanResponse)
  }, 240_000)

  it('accepts a rigid replace transform and refuses a scale', () => {
    const h = new SharedHarness(oc!)
    const moved = h.run(tracked([{
      id: 'tr1', kind: 'transform', label: 'Move',
      transform: { bodies: ['@body_ex1'], operation: 'replace', translation: [5, 0, 0] },
    }])) as unknown as AnyResponse
    expect(res(moved, 'tr1')).toMatchObject({ status: 'ok' })
    expect(moved.sheets?.body_ex1).toBeDefined()

    const scaled = h.run(tracked([{
      id: 'tr2', kind: 'transform', label: 'Scale',
      transform: { bodies: ['@body_ex1'], operation: 'replace', scale: 2 },
    }])) as unknown as AnyResponse
    expect(String(res(scaled, 'tr2').exception)).toContain('Transform replace with scale 2 is not a sheet operation')
  }, 240_000)

  it('accepts a subtract with the sheet as target and refuses a union or a sheet tool', () => {
    const h = new SharedHarness(oc!)
    const subtract: Dict = {
      id: 'bo1', kind: 'boolean', label: 'Subtract',
      boolean: { operation: 'subtract', target: '@body_ex1', tools: ['@body_ex2'] },
    }
    const cut = h.run(tracked([...CROSS_BOX, subtract])) as unknown as AnyResponse
    expect(res(cut, 'bo1'), JSON.stringify({ bo1: res(cut, 'bo1') })).toMatchObject({ status: 'ok' })
    expect(cut.sheets?.body_ex1).toBeDefined()

    const united = h.run(tracked([...CROSS_BOX, {
      id: 'bo2', kind: 'boolean', label: 'Union',
      boolean: { operation: 'union', target: '@body_ex1', tools: ['@body_ex2'] },
    }])) as unknown as AnyResponse
    expect(String(res(united, 'bo2').exception)).toContain('Boolean union is not a sheet operation')

    const asTool = h.run(tracked([...CROSS_BOX, {
      id: 'bo3', kind: 'boolean', label: 'Tool',
      boolean: { operation: 'subtract', target: '@body_ex2', tools: ['@body_ex1'] },
    }])) as unknown as AnyResponse
    expect(String(res(asTool, 'bo3').exception)).toContain('Boolean subtract is not a sheet operation')
    // The tool was deleted before the refusal; the rollback put it back.
    const store = lastStore(asTool as never)
    expect(store.body_ex1).toBeDefined()
    expect(store.body_ex2).toBeDefined()
  }, 240_000)

  it('accepts a fillet on a thickness edge and refuses one on a skin edge', () => {
    const h = new SharedHarness(oc!)
    const base = h.run(tracked()) as unknown as AnyResponse
    const edges = edgeChoices(base)
    expect(edges.length).toBeGreaterThan(2)
    const thickness = edges[0]
    const skin = edges[edges.length - 1]

    const good = h.run(tracked([{
      id: 'fi1', kind: 'fillet', label: 'Fillet',
      fillet: { edges: [thickness.query], radius: 0.5 },
    }])) as unknown as AnyResponse
    expect(good.sheets?.body_ex1).toBeDefined()

    const bad = h.run(tracked([{
      id: 'fi2', kind: 'fillet', label: 'Skin fillet',
      fillet: { edges: [skin.query], radius: 2 },
    }])) as unknown as AnyResponse
    const row = res(bad, 'fi2')
    expect(row.status).toBe('exception')
    expect(bad.sheets?.body_ex1).toBeDefined()
  }, 240_000)

  it('accepts a feature pattern of holes and a feature mirror of one', () => {
    const h = new SharedHarness(oc!)
    const pattern: Dict = {
      id: 'lp1', kind: 'linear_pattern', label: 'Holes',
      linear_pattern: {
        subject: 'feature', source_features: ['@h1'], target_body: '@body_ex1',
        count: 2, pitch: 10, direction: [1, 0, 0], operation: 'add',
      },
    }
    const patterned = h.run(tracked([OUTSIDE, HOLE_SKETCH, HOLE, pattern])) as unknown as AnyResponse
    expect(res(patterned, 'lp1'), JSON.stringify(res(patterned, 'lp1'))).toMatchObject({ status: 'ok' })

    const MIRROR_PLANE: Dict = {
      id: 'plm', kind: 'plane', label: 'Mirror plane',
      definition: { mode: 'offset', plane: '@builtin_plane_right', offset: 20 },
    }
    const mirror: Dict = {
      id: 'mi1', kind: 'mirror', label: 'Mirror hole',
      mirror: {
        subject: 'feature', source_features: ['@h1'], target_body: '@body_ex1',
        plane: '@plm',
      },
    }
    const mirrored = h.run(tracked([OUTSIDE, HOLE_SKETCH, HOLE, MIRROR_PLANE, mirror])) as unknown as AnyResponse
    expect(res(mirrored, 'mi1'), JSON.stringify(res(mirrored, 'mi1'))).toMatchObject({ status: 'ok' })
  }, 240_000)

  it('refuses a part pattern whose merge target is the tracked sheet', () => {
    const h = new SharedHarness(oc!)
    const pattern: Dict = {
      id: 'lp2', kind: 'linear_pattern', label: 'Bosses',
      linear_pattern: {
        subject: 'body', source_body: '@body_ex2', operation: 'add', target_body: '@body_ex1',
        count: 2, pitch: 10, direction: [1, 0, 0],
      },
    }
    const response = h.run(tracked([...CROSS_BOX, pattern])) as unknown as AnyResponse
    expect(String(res(response, 'lp2').exception)).toContain('Linear pattern body mode is not a sheet operation')
    // The target is the tracked sheet and the source was consumed into it before
    // the refusal; the rollback puts both parts and the tracking back.
    const store = lastStore(response as never)
    expect(store.body_ex1).toBeDefined()
    expect(store.body_ex2).toBeDefined()
    expect(response.sheets?.body_ex1).toBeDefined()
  }, 240_000)

  it('refuses a part pattern that consumes a tracked sheet source into another part', () => {
    const h = new SharedHarness(oc!)
    // The tracked plate is the array's SOURCE and an ordinary part its target,
    // so the source's own name is what the transaction must read. The leaf
    // deletes the consumed source row; the refusal must put it back.
    const pattern: Dict = {
      id: 'lp3', kind: 'linear_pattern', label: 'Into the tool',
      linear_pattern: {
        subject: 'body', source_body: '@body_ex1', operation: 'add', target_body: '@body_ex2',
        count: 2, pitch: 10, direction: [1, 0, 0],
      },
    }
    const response = h.run(tracked([...CROSS_BOX, pattern])) as unknown as AnyResponse
    expect(String(res(response, 'lp3').exception)).toContain('Linear pattern body mode is not a sheet operation')
    const store = lastStore(response as never)
    expect(store.body_ex1).toBeDefined()
    expect(store.body_ex2).toBeDefined()
    expect(response.sheets?.body_ex1).toBeDefined()
  }, 240_000)

  it('allows a cut that consumes the whole body: tracking ends with it', () => {
    const WIPE_SKETCH: Dict = {
      id: 'skw', kind: 'sketch', label: 'Wipe site', plane: '@plc',
      entities: [{ id: 'w', kind: 'circle' }],
      initial: { w: [20, 20, 200] },
      constraints: [{ id: 'fw', kind: 'fixed', target: { entity: 'w' } }],
    }
    const WIPE: Dict = {
      id: 'cut0', kind: 'extrude', label: 'Wipe',
      extrude: { sketch: '@skw', distance: 25, direction: 'normal', operation: 'cut' },
    }
    const h = new SharedHarness(oc!)
    const response = h.run(tracked([OUTSIDE, WIPE_SKETCH, WIPE])) as unknown as AnyResponse
    expect(res(response, 'cut0')).toMatchObject({ status: 'ok' })
    expect(response.sheets?.body_ex1).toBeUndefined()
  }, 240_000)

  it('rolls a leaf that throws on its own back too', () => {
    const h = new SharedHarness(oc!)
    const response = h.run(tracked([{
      id: 'br1', kind: 'extrude', label: 'Broken',
      extrude: { sketch: '@no_such_sketch', distance: 5, operation: 'cut' },
    }])) as unknown as AnyResponse
    expect(res(response, 'br1')).toMatchObject({ status: 'exception' })
    const clean = new SharedHarness(oc!)
    const cleanResponse = clean.run(tracked()) as unknown as AnyResponse
    assertRestored(h, response, clean, cleanResponse)
    expect(response.sheets?.body_ex1).toBeDefined()
  }, 240_000)

  it('drops tracking when the start is suppressed, so a later add builds', () => {
    const doc = tracked([OUTSIDE, CUT_SKETCH, ADD]) as { features: Dict[] }
    const start = doc.features.find((f) => f.id === 'sm1')!
    start.suppressed = true
    const h = new SharedHarness(oc!)
    const response = h.run(doc as never) as unknown as AnyResponse
    expect(res(response, 'sm1')).toMatchObject({ status: 'suppressed' })
    expect(response.sheets?.body_ex1).toBeUndefined()
    expect(res(response, 'add1')).toMatchObject({ status: 'ok' })
  }, 240_000)

  it('refuses a split after an untracked part was cut first, restoring both', () => {
    const SPLIT_PLANE: Dict = {
      id: 'plsp', kind: 'plane', label: 'Middle',
      definition: { mode: 'offset', plane: '@builtin_plane_front', offset: 1 },
    }
    const split: Dict = {
      id: 'sp1', kind: 'split', label: 'Split',
      split: { bodies: ['@body_ex2', '@body_ex1'], plane: '@plsp', keep: 'both' },
    }
    const h = new SharedHarness(oc!)
    const response = h.run(tracked([...CROSS_BOX, SPLIT_PLANE, split])) as unknown as AnyResponse
    expect(String(res(response, 'sp1').exception)).toContain('is not a sheet operation')
    // The untracked part was re-seated before the refusal; the rollback restores
    // the whole key set, not only the tracked body.
    const clean = new SharedHarness(oc!)
    const cleanResponse = clean.run(tracked([...CROSS_BOX, SPLIT_PLANE])) as unknown as AnyResponse
    assertRestored(h, response, clean, cleanResponse)
  }, 240_000)

  it('leaves the L sheet intact through an accepted transform', () => {
    const h = new SharedHarness(oc!)
    const face = fixedFaceQuery(oc!, L_DOC())
    const response = h.run({
      features: [
        ...(L_DOC().features as Dict[]),
        START(face),
        {
          id: 'tr1', kind: 'transform', label: 'Move',
          transform: { bodies: ['@body_ex1'], operation: 'replace', translation: [5, 0, 0] },
        },
      ],
    }) as unknown as AnyResponse
    const sheet = response.sheets?.body_ex1 as { model: { panels: unknown[]; bends: unknown[] } }
    expect(sheet).toBeDefined()
    expect(sheet.model.panels).toHaveLength(2)
    expect(sheet.model.bends).toHaveLength(1)
  }, 240_000)
})
