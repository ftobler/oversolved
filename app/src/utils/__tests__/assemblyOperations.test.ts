import { describe, it, expect, vi } from 'vitest'
import { ASSEMBLY_OPERATIONS, fixFirstPart, runAssemblyOperation, type AssemblyOperationHost, type AssemblyOperationId, type AssemblyOperationInputs } from '@/utils/assemblyOperations'
import { planAssemblyOperation } from '@/testing/assemblyPlanOracle'

import {
  AssemblyOriginAlwaysVisibleError,
  assemblyDocEquals,
  findInstance,
  findMate,
  setBuiltinVisible,
  setInstancePosition,
} from '@/utils/assemblyMutations'
import { ASSEMBLY_ORIGIN_ID } from '@/utils/assemblyBuiltins'
import { IDENTITY_TRANSFORM, quatFromEulerXyz } from '@/utils/transform3d'
import type { AssemblyDoc, Transform3D } from '@/types/cad'
import { applyAssemblyWire } from '@/testing/assemblyWireApply'

// The literal policy table from the plan. Every cell is pinned, so adding an
// operation with the wrong bake/undo/solve fails here rather than silently
// re-deriving the policy in the page.
const EXPECTED: Array<Pick<
  (typeof ASSEMBLY_OPERATIONS)[AssemblyOperationId],
  'id' | 'label' | 'bake' | 'undo' | 'solve'
>> = [
  { id: 'add_part', label: 'Add part', bake: true, undo: 'one-shot', solve: 'solve' },
  { id: 'add_parts', label: 'Add part', bake: true, undo: 'one-shot', solve: 'solve' },
  { id: 'paste_parts', label: 'Paste parts', bake: true, undo: 'one-shot', solve: 'solve' },
  { id: 'duplicate_part', label: 'Duplicate part', bake: true, undo: 'one-shot', solve: 'solve' },
  { id: 'align_part', label: 'Align part', bake: true, undo: 'one-shot', solve: 'solve' },
  { id: 'delete_part', label: 'Delete part', bake: true, undo: 'one-shot', solve: 'solve' },
  { id: 'set_part_visible', label: 'Toggle visibility', bake: false, undo: 'one-shot', solve: 'skip' },
  { id: 'set_builtin_visible', label: 'Toggle plane visibility', bake: false, undo: 'one-shot', solve: 'skip' },
  { id: 'set_part_fixed', label: 'Fix/unfix part', bake: true, undo: 'fold', solve: 'defer' },
  { id: 'set_part_fixed_oneshot', label: 'Fix/unfix part', bake: true, undo: 'one-shot', solve: 'defer' },
  { id: 'set_part_position', label: 'Set position', bake: true, undo: 'fold', solve: 'solve' },
  { id: 'set_part_rotation', label: 'Set rotation', bake: true, undo: 'fold', solve: 'solve' },
  { id: 'set_part_doc', label: 'Replace part', bake: true, undo: 'fold', solve: 'solve' },
  { id: 'add_mate', label: 'Add mate', bake: false, undo: 'one-shot', solve: 'skip' },
  { id: 'set_mate_ref', label: 'Pick mate reference', bake: false, undo: 'fold', solve: 'defer' },
  { id: 'clear_mate_ref', label: 'Clear mate reference', bake: false, undo: 'one-shot', solve: 'solve' },
  { id: 'delete_mate', label: 'Delete mate', bake: true, undo: 'one-shot', solve: 'solve' },
  { id: 'update_mate', label: 'Edit mate', bake: false, undo: 'fold', solve: 'defer' },
  { id: 'reorder_part', label: 'Reorder part', bake: false, undo: 'one-shot', solve: 'skip' },
  { id: 'reorder_mate', label: 'Reorder mate', bake: false, undo: 'one-shot', solve: 'skip' },
  { id: 'rename_mate', label: 'Rename mate', bake: false, undo: 'one-shot', solve: 'skip' },
]

function instanceFeature(handle: string, tx: number, fixed = false, transform: Partial<Transform3D> = {}) {
  return {
    id: `fp-${handle}`,
    kind: 'part_instance' as const,
    instance: {
      handle, doc_id: `d-${handle}`, doc_rev: 1,
      transform: { ...IDENTITY_TRANSFORM, tx, ...transform }, visible: true, fixed,
    },
  }
}

function docWithInstances(handles: string[]): AssemblyDoc {
  return { kind: 'assembly', features: handles.map(h => instanceFeature(h, 0)) }
}

// A rich doc that gives every table id a real change to make.
function operationDoc(): AssemblyDoc {
  return {
    kind: 'assembly',
    features: [
      { id: 'Origin', kind: 'origin' },
      { id: 'Plane XY', kind: 'plane' },
      // A non-aligned pose so align_part changes the document while the
      // position (3, 0, 0) and rotation (90, 0, 0) inputs still differ too.
      instanceFeature('p1', 1, false, {
        ty: 2,
        qx: Math.sin(Math.PI / 18),
        qw: Math.cos(Math.PI / 18),
      }),
      instanceFeature('p2', 0),
      { id: 'm1', kind: 'mate', mate: {
        kind: 'fixed', ref_a: { part: 'p1', anchor: 'a1' }, ref_b: { part: 'p2', anchor: 'b1' },
      } },
      { id: 'm2', kind: 'mate', mate: {
        kind: 'spherical', ref_a: { part: 'p1', anchor: 'a2' }, ref_b: { part: 'p2', anchor: 'b2' },
      } },
    ],
  }
}

// The exact app-side signature of `runAssemblyOperation` is generic per id;
// the table test only needs one value per id.
const INPUTS: { [K in AssemblyOperationId]: AssemblyOperationInputs[K] } = {
  add_part: { docId: 'd-new', docRev: 3 },
  add_parts: [{ docId: 'd-new-a', docRev: 3 }, { docId: 'd-new-b', docRev: 3 }],
  paste_parts: {
    parts: [{ docId: 'd-new', docRev: 3, handle: 'q1', featureId: 'fq1' }],
    mates: [{ id: 'mq', mate: { kind: 'fixed', ref_a: { part: 'q1', anchor: 'a' }, ref_b: { part: 'p1', anchor: 'b' } } }],
  },
  duplicate_part: 'p1',
  align_part: { handle: 'p1' },
  delete_part: 'p1',
  set_part_visible: { handle: 'p1', visible: false },
  // The origin is never toggleable; the table exercises a plane write.
  set_builtin_visible: { id: 'Plane XY', visible: true },
  set_part_fixed: { handle: 'p1', fixed: true },
  set_part_fixed_oneshot: { handle: 'p1', fixed: true },
  set_part_position: { handle: 'p1', pos: { tx: 3, ty: 0, tz: 0 } },
  set_part_rotation: { handle: 'p1', euler: { rx: 90, ry: 0, rz: 0 } },
  set_part_doc: { handle: 'p1', docId: 'd-new' },
  add_mate: { kind: 'fixed', id: 'new-mate' },
  set_mate_ref: { id: 'm1', field: 'ref_a', ref: { part: 'p2', anchor: 'b2' } },
  clear_mate_ref: { id: 'm1', field: 'ref_b' },
  delete_mate: 'm1',
  update_mate: { id: 'm1', patch: { offset: 4 } },
  reorder_part: { movingHandle: 'p2', beforeHandle: 'p1' },
  reorder_mate: { movingId: 'm2', beforeId: 'm1' },
  rename_mate: { id: 'm1', label: 'Renamed' },
}

const IDS = Object.keys(ASSEMBLY_OPERATIONS) as AssemblyOperationId[]

describe('ASSEMBLY_OPERATIONS table', () => {
  it('pins every bake/undo/solve cell', () => {
    const actual = IDS.map(id => ({
      id,
      // Resolved through the plan builder rather than read off the table: the
      // built-in visibility label is the one cell that consults the document,
      // so the pin asserts the wording the toolbar tooltip will actually show
      // for the feature the input names.
      label: planAssemblyOperation(id, INPUTS[id], { doc: operationDoc(), transforms: {} })!.label,
      bake: ASSEMBLY_OPERATIONS[id].bake,
      undo: ASSEMBLY_OPERATIONS[id].undo,
      solve: ASSEMBLY_OPERATIONS[id].solve,
    }))
    expect(actual).toEqual(EXPECTED)
  })

  it('every entry is schema-valid', () => {
    for (const id of IDS) {
      const def = ASSEMBLY_OPERATIONS[id]
      expect(typeof def.id).toBe('string')
      expect(def.id.length).toBeGreaterThan(0)
      // The built-in visibility label is the one resolver rather than a
      // constant, so the wording it must produce is read through the plan.
      const label = typeof def.label === 'string'
        ? def.label
        : planAssemblyOperation(id, INPUTS[id], { doc: operationDoc(), transforms: {} })!.label
      expect(typeof label).toBe('string')
      expect(label.length).toBeGreaterThan(0)
      expect(typeof def.bake).toBe('boolean')
      expect(['one-shot', 'fold']).toContain(def.undo)
      expect(['solve', 'defer', 'skip']).toContain(def.solve)
    }
  })
})

describe('planAssemblyOperation', () => {
  it('returns null when there is no doc', () => {
    expect(planAssemblyOperation('add_part', INPUTS.add_part, { doc: null, transforms: {} })).toBeNull()
  })

  it('bakes the solved pose into the seed before add_part appends', () => {
    const pre = { kind: 'assembly' as const, features: [instanceFeature('p1', 0)] }
    const transforms = { p1: { ...IDENTITY_TRANSFORM, tx: 5 } }
    const plan = planAssemblyOperation('add_part', { docId: 'd2', docRev: 1 }, { doc: pre, transforms })!
    expect(plan.changed).toBe(true)
    expect(findInstance(plan.doc, 'p1')!.transform.tx).toBe(5)
  })

  it('does not bake for update_mate or set_part_visible', () => {
    const pre = { kind: 'assembly' as const, features: [
      instanceFeature('p1', 0),
      { id: 'm1', kind: 'mate' as const, mate: {
        kind: 'fixed' as const, ref_a: { part: 'p1', anchor: 'a1' }, ref_b: { part: 'p1', anchor: 'a2' },
      } },
    ] }
    const transforms = { p1: { ...IDENTITY_TRANSFORM, tx: 5 } }

    const matePlan = planAssemblyOperation('update_mate', INPUTS.update_mate, { doc: pre, transforms })!
    expect(findInstance(matePlan.doc, 'p1')!.transform.tx).toBe(0)
    expect(findMate(matePlan.doc, 'm1')!.offset).toBe(4)

    const visPlan = planAssemblyOperation('set_part_visible', INPUTS.set_part_visible, { doc: pre, transforms })!
    expect(findInstance(visPlan.doc, 'p1')!.transform.tx).toBe(0)
  })

  it('pins the solve cells that defer', () => {
    const doc = operationDoc()
    const ctx = { doc, transforms: {} }
    expect(planAssemblyOperation('update_mate', INPUTS.update_mate, ctx)!.solve).toBe('defer')
    expect(planAssemblyOperation('set_part_position', INPUTS.set_part_position, ctx)!.solve).toBe('solve')
    expect(planAssemblyOperation('set_part_visible', INPUTS.set_part_visible, ctx)!.solve).toBe('skip')
  })

  it('reports a value no-op as unchanged', () => {
    const doc = docWithInstances(['p1'])
    const plan = planAssemblyOperation('set_part_visible', { handle: 'p1', visible: true }, { doc, transforms: {} })!
    expect(plan.changed).toBe(false)
    expect(plan.doc).toEqual(doc)
  })

  // The label is the one cell that resolves from the document: a plane's tree
  // eye needs its row named in the undo tooltip. The origin no longer has an eye
  // and refuses a write; its synthetic row here only pins the label resolver's
  // wording, not a toggle that exists in the tree.
  it('labels the built-in visibility toggle after the feature the id names', () => {
    const doc: AssemblyDoc = {
      kind: 'assembly',
      features: [
        { id: 'Origin', kind: 'origin' },
        { id: 'Plane XY', kind: 'plane' },
        instanceFeature('p1', 0),
      ],
    }
    const origin = planAssemblyOperation(
      'set_builtin_visible', { id: 'Origin', visible: true }, { doc, transforms: {} },
    )!
    const plane = planAssemblyOperation(
      'set_builtin_visible', { id: 'Plane XY', visible: true }, { doc, transforms: {} },
    )!
    expect(origin.label).toBe('Toggle origin visibility')
    expect(plane.label).toBe('Toggle plane visibility')
  })

  it('reports a bake-only change on a value no-op as unchanged', () => {
    // p1 is already fixed, so the flag apply is a value no-op for it. p2 is
    // free and its stored seed (tx 0) differs from its solved transform (tx 7),
    // so the bake DOES change the document. That incidental bake must not read
    // as an operation change, or the undo step it earns would restore p2's stale
    // seed that the bake just refreshed. Under the old pre-op comparison
    // (assemblyDocEquals(pre, doc)) this reports changed=true.
    //
    // p1's own solved pose agrees with its seed, which is what the solver
    // guarantees for a fixed part: it echoes that seed verbatim. A divergence
    // would be a real write, not a value no-op, because the toggle freezes the
    // toggled instance's solved pose into its seed whichever way the flag goes.
    const doc: AssemblyDoc = {
      kind: 'assembly',
      features: [instanceFeature('p1', 0, true), instanceFeature('p2', 0)],
    }
    const transforms = {
      p1: { ...IDENTITY_TRANSFORM },
      p2: { ...IDENTITY_TRANSFORM, tx: 7 },
    }
    const plan = planAssemblyOperation(
      'set_part_fixed_oneshot', { handle: 'p1', fixed: true }, { doc, transforms },
    )!
    expect(plan.changed).toBe(false)
  })

  // The flag-only setter wrote `{ fixed: false }` over an instance that never
  // carried the key, and the funnel's no-op guard read the materialized key as
  // a real change: one dead undo entry plus a `fixed: false` that survives into
  // the YAML forever. setInstanceFixedFromSolved reads an absent flag as false,
  // so both fixed cells route through it.
  describe('the fixed-flag guard', () => {
    // Every other fixture here writes `fixed` explicitly (instanceFeature
    // does), so the "never carried the key" shape is built by hand.
    function unfixedFeature(handle: string) {
      const instance = {
        handle, doc_id: `d-${handle}`, doc_rev: 1,
        transform: { ...IDENTITY_TRANSFORM }, visible: true,
      }
      return { id: `fp-${handle}`, kind: 'part_instance' as const, instance }
    }

    const noKeyDoc = (): AssemblyDoc => ({ kind: 'assembly', features: [unfixedFeature('p1')] })

    it('charges no undo entry for a no-op unfix over an instance that carries no fixed key', () => {
      const plan = planAssemblyOperation(
        'set_part_fixed_oneshot', { handle: 'p1', fixed: false }, { doc: noKeyDoc(), transforms: {} },
      )!
      expect(plan.changed).toBe(false)
      // The key must not appear at all, which is what made the old entry dead
      // AND left the key in the saved document.
      expect('fixed' in findInstance(plan.doc, 'p1')!).toBe(false)
    })

    // The instance already carries `fixed: false`, so re-setting it is a no-op
    // that must neither write the key again nor charge an entry.
    it('charges no undo entry for re-setting the flag an instance already carries', () => {
      const doc = docWithInstances(['p1'])
      expect(findInstance(doc, 'p1')!.fixed).toBe(false)
      const plan = planAssemblyOperation(
        'set_part_fixed', { handle: 'p1', fixed: false }, { doc, transforms: {} },
      )!
      expect(plan.changed).toBe(false)
      expect(findInstance(plan.doc, 'p1')!.fixed).toBe(false)
    })
  })
})

describe('runAssemblyOperation effect dispatch', () => {
  // `doc` is the caller's mirror; the two mutators apply against a separate
  // live doc, exactly as useAssemblyUndoRedo does, so the tests can make the
  // two disagree.
  function fakeHost(mirror: AssemblyDoc = operationDoc(), live: AssemblyDoc = mirror): AssemblyOperationHost & {
    applySession: ReturnType<typeof vi.fn>
    applyOneShot: ReturnType<typeof vi.fn>
    requestSolve: ReturnType<typeof vi.fn>
    requestSolveOrDefer: ReturnType<typeof vi.fn>
    live: () => AssemblyDoc
  } {
    let current = live
    const host = {
      doc: mirror,
      liveDoc: () => current,
      transforms: {},
      applySession: vi.fn((_label, mutation) => {
        const next = applyAssemblyWire(current, mutation)
        const changed = !assemblyDocEquals(current, next)
        current = next
        return changed
      }),
      applyOneShot: vi.fn((_label, mutation) => {
        const next = applyAssemblyWire(current, mutation)
        const changed = !assemblyDocEquals(current, next)
        current = next
        return changed
      }),
      requestSolve: vi.fn(),
      requestSolveOrDefer: vi.fn(),
      live: () => current,
    }
    // The tests write `host.doc` to stand in for a document change between
    // operations; the engine's live doc is what the operation actually reads.
    Object.defineProperty(host, 'doc', {
      get: () => current,
      set: (value: AssemblyDoc) => { current = value },
      enumerable: true,
    })
    return host
  }

  it('fires exactly the host effect each cell names', () => {
    for (const id of IDS) {
      const host = fakeHost()
      runAssemblyOperation(id, INPUTS[id] as never, host)
      const { undo, solve } = ASSEMBLY_OPERATIONS[id]
      if (undo === 'one-shot') {
        expect(host.applyOneShot, `${id} should be one-shot`).toHaveBeenCalledTimes(1)
        expect(host.applySession, `${id} should not fold`).not.toHaveBeenCalled()
      } else {
        expect(host.applySession, `${id} should fold`).toHaveBeenCalledTimes(1)
        expect(host.applyOneShot, `${id} should not be one-shot`).not.toHaveBeenCalled()
      }
      const solveCalls = solve === 'solve' || solve === 'defer' ? 1 : 0
      expect(host.requestSolve, `${id} solve cell`).toHaveBeenCalledTimes(solve === 'solve' ? 1 : 0)
      expect(host.requestSolveOrDefer, `${id} solve cell`).toHaveBeenCalledTimes(solve === 'defer' ? 1 : 0)
      expect(host.requestSolve.mock.calls.length + host.requestSolveOrDefer.mock.calls.length).toBe(solveCalls)
    }
  })

  it('a value no-op is decided by the engine and spends no solve', () => {
    const host = fakeHost()
    host.doc = docWithInstances(['p1'])
    runAssemblyOperation('set_part_visible', { handle: 'p1', visible: true }, host)
    // The preflight no longer applies the document; the engine's applied result
    // is the one no-op decision, and the solve cell fires only after it.
    expect(host.applyOneShot).toHaveBeenCalledTimes(1)
    expect(host.applyOneShot.mock.results[0]?.value).toBe(false)
    expect(host.applySession).not.toHaveBeenCalled()
    expect(host.requestSolve).not.toHaveBeenCalled()
    expect(host.requestSolveOrDefer).not.toHaveBeenCalled()
  })

  it('a no-op against the live doc requests no solve after the engine answer', () => {
    // The preflight reads the engine's live doc, not the page mirror. The live
    // doc already sits at the requested position, so the applied result is
    // false and the solve cell does not fire.
    const mirror = docWithInstances(['p1'])
    const live = setInstancePosition(mirror, 'p1', { tx: 3, ty: 0, tz: 0 })
    const host = fakeHost(mirror, live)
    runAssemblyOperation('set_part_position', { handle: 'p1', pos: { tx: 3, ty: 0, tz: 0 } }, host)

    expect(host.applySession).toHaveBeenCalledTimes(1)
    expect(host.applySession.mock.results[0]?.value).toBe(false)
    expect(host.applyOneShot).not.toHaveBeenCalled()
    expect(host.requestSolve).not.toHaveBeenCalled()
    expect(host.requestSolveOrDefer).not.toHaveBeenCalled()
  })

  it('a bake-only value no-op touches no effect', () => {
    // The free p2 makes the bake a real document diff; the flag apply on the
    // already-fixed p1 is still a value no-op, so no effect may fire. p1's
    // solved pose matches its seed, as the solver guarantees for a fixed part.
    const host = fakeHost()
    host.doc = { kind: 'assembly', features: [instanceFeature('p1', 0, true), instanceFeature('p2', 0)] }
    host.transforms = {
      p1: { ...IDENTITY_TRANSFORM },
      p2: { ...IDENTITY_TRANSFORM, tx: 7 },
    }
    runAssemblyOperation('set_part_fixed_oneshot', { handle: 'p1', fixed: true }, host)
    expect(host.applyOneShot).toHaveBeenCalledTimes(1)
    expect(host.applyOneShot.mock.results[0]?.value).toBe(false)
    expect(host.applySession).not.toHaveBeenCalled()
  })

  // Both fixed cells now write the flag through the guarded setter, so a toggle
  // that changes nothing must fire no effect from either of them.
  it('a no-op fixed toggle touches no effect from either fixed cell', () => {
    for (const id of ['set_part_fixed', 'set_part_fixed_oneshot'] as const) {
      const host = fakeHost()
      host.doc = { kind: 'assembly', features: [{
        id: 'fp-p1',
        kind: 'part_instance' as const,
        // No `fixed` key at all: the shape the flag-only setter used to write
        // `{ fixed: false }` over.
        instance: { handle: 'p1', doc_id: 'd-p1', doc_rev: 1, transform: { ...IDENTITY_TRANSFORM }, visible: true },
      }] }
      runAssemblyOperation(id, { handle: 'p1', fixed: false }, host)
      const applied = id === 'set_part_fixed' ? host.applySession : host.applyOneShot
      expect(applied, id).toHaveBeenCalledTimes(1)
      expect(applied.mock.results[0]?.value, id).toBe(false)
      expect(host.requestSolveOrDefer, id).not.toHaveBeenCalled()
    }
  })

  // The split STEP import's batch: one undo entry for the whole set, and the
  // live-part guard refusing the set before anything lands.
  describe('align_part', () => {
    function eulerTransform(rx: number, ry: number, rz: number, tx = 0, ty = 0, tz = 0): Transform3D {
      const [qx, qy, qz, qw] = quatFromEulerXyz([
        (rx * Math.PI) / 180,
        (ry * Math.PI) / 180,
        (rz * Math.PI) / 180,
      ])
      return { ...IDENTITY_TRANSFORM, tx, ty, tz, qx, qy, qz, qw }
    }

    it('snaps the settled pose, not the seed, and bakes moved neighbours', () => {
      const doc: AssemblyDoc = {
        kind: 'assembly',
        features: [
          instanceFeature('p1', 4, true),
          instanceFeature('p2', 0),
        ],
      }
      const transforms = {
        p1: eulerTransform(0, 0, 40, 9),
        p2: { ...IDENTITY_TRANSFORM, tx: 7 },
      }
      const plan = planAssemblyOperation(
        'align_part',
        { handle: 'p1' },
        { doc, transforms, moved: new Set(['p1', 'p2']) },
      )!
      expect(plan.changed).toBe(true)
      expect(plan.label).toBe('Align part')
      const p1 = findInstance(plan.doc, 'p1')!
      expect(p1.fixed).toBe(true)
      expect([p1.transform.tx, p1.transform.ty, p1.transform.tz]).toEqual([0, 0, 0])
      const [qx, qy, qz, qw] = quatFromEulerXyz([0, 0, Math.PI / 4])
      expect([p1.transform.qx, p1.transform.qy, p1.transform.qz, p1.transform.qw])
        .toEqual([qx, qy, qz, qw])
      // The other free mover was baked in the same step.
      expect(findInstance(plan.doc, 'p2')!.transform.tx).toBe(7)
    })

    it('treats a missing handle and an already-aligned pose as value no-ops', () => {
      const doc = docWithInstances(['p1'])
      const missing = planAssemblyOperation('align_part', { handle: 'gone' }, { doc, transforms: {} })!
      expect(missing.changed).toBe(false)
      expect(missing.doc).toEqual(doc)
      const aligned = planAssemblyOperation('align_part', { handle: 'p1' }, { doc, transforms: {} })!
      expect(aligned.changed).toBe(false)
      expect(aligned.doc).toEqual(doc)
    })

    it('canonicalises a near-aligned pose once, then is a no-op', () => {
      const doc = docWithInstances(['p1'])
      const near = eulerTransform(0, 0, 44.999999, 2)
      const first = planAssemblyOperation(
        'align_part', { handle: 'p1' }, { doc, transforms: { p1: near } },
      )!
      expect(first.changed).toBe(true)
      const settled = findInstance(first.doc, 'p1')!.transform
      const second = planAssemblyOperation(
        'align_part', { handle: 'p1' }, { doc: first.doc, transforms: { p1: settled } },
      )!
      expect(second.changed).toBe(false)
      expect(second.doc).toEqual(first.doc)
    })

    it('runs as one one-shot step with one solve and no session fold', () => {
      const host = fakeHost()
      host.transforms = {
        p1: eulerTransform(0, 0, 40, 5),
      }
      runAssemblyOperation('align_part', { handle: 'p1' }, host)
      expect(host.applyOneShot).toHaveBeenCalledTimes(1)
      expect(host.applyOneShot.mock.calls[0]?.[0]).toBe('Align part')
      expect(host.applySession).not.toHaveBeenCalled()
      expect(host.requestSolve).toHaveBeenCalledTimes(1)
      expect(host.requestSolveOrDefer).not.toHaveBeenCalled()
      expect(host.applyOneShot.mock.calls[0]?.[1]).toMatchObject({
        type: 'align_part', handle: 'p1', euler: { rx: 0, ry: 0, rz: 45 },
      })
    })

    it('spends no solve for an already-aligned pose or a missing handle', () => {
      for (const handle of ['p1', 'missing']) {
        const host = fakeHost()
        host.doc = docWithInstances(['p1'])
        host.transforms = { p1: { ...IDENTITY_TRANSFORM } }
        runAssemblyOperation('align_part', { handle }, host)
        expect(host.applyOneShot, handle).toHaveBeenCalledTimes(1)
        expect(host.applyOneShot.mock.results[0]?.value, handle).toBe(false)
        expect(host.requestSolve, handle).not.toHaveBeenCalled()
      }
    })
  })

  describe('add_parts', () => {
    const PARTS = [
      { docId: 'd-a', docRev: 0 },
      { docId: 'd-b', docRev: 0 },
      { docId: 'd-c', docRev: 0 },
    ]

    it('appends every instance under one undo entry and one solve', () => {
      const host = fakeHost({ kind: 'assembly', features: [] })
      host.knownPartIds = new Set(['d-a', 'd-b', 'd-c'])

      runAssemblyOperation('add_parts', PARTS, host)

      expect(host.applyOneShot).toHaveBeenCalledTimes(1)
      expect(host.applySession).not.toHaveBeenCalled()
      expect(host.requestSolve).toHaveBeenCalledTimes(1)
      const docIds = (host.live().features ?? []).map(f => f.instance?.doc_id)
      expect(docIds).toEqual(['d-a', 'd-b', 'd-c'])
    })

    it('refuses the whole batch when any id is not a live part', () => {
      const host = fakeHost({ kind: 'assembly', features: [] })
      host.knownPartIds = new Set(['d-a', 'd-b'])

      expect(() => runAssemblyOperation('add_parts', PARTS, host))
        .toThrow(/^Part is not a live entry in this workspace$/)
      expect(host.applyOneShot).not.toHaveBeenCalled()
      expect(host.applySession).not.toHaveBeenCalled()
      expect(host.requestSolve).not.toHaveBeenCalled()
      expect(host.live().features ?? []).toEqual([])
    })

    it('an empty batch is a no-op', () => {
      const host = fakeHost({ kind: 'assembly', features: [] })

      runAssemblyOperation('add_parts', [], host)

      expect(host.applyOneShot).toHaveBeenCalledTimes(1)
      expect(host.applyOneShot.mock.results[0]?.value).toBe(false)
      expect(host.requestSolve).not.toHaveBeenCalled()
    })
  })

  // The clipboard paste: instances then mates in one undo entry, the live-part
  // and cycle guards refusing the whole set first.
  describe('paste_parts', () => {
    const INPUT: AssemblyOperationInputs['paste_parts'] = {
      parts: [
        { docId: 'd-a', docRev: 0, handle: 'q1', featureId: 'fq1' },
        { docId: 'd-b', docRev: 0, handle: 'q2', featureId: 'fq2' },
      ],
      mates: [{ id: 'mq', mate: { kind: 'rotating', ref_a: { part: 'q1', anchor: 'a' }, ref_b: { part: 'q2', anchor: 'b' } } }],
    }

    it('appends the instances and the mate under one undo entry and one solve', () => {
      const host = fakeHost({ kind: 'assembly', features: [] })
      host.knownPartIds = new Set(['d-a', 'd-b'])

      runAssemblyOperation('paste_parts', INPUT, host)

      expect(host.applyOneShot).toHaveBeenCalledTimes(1)
      expect(host.applyOneShot.mock.calls[0]?.[0]).toBe('Paste parts')
      expect(host.requestSolve).toHaveBeenCalledTimes(1)
      expect((host.live().features ?? []).map(f => f.id)).toEqual(['fq1', 'fq2', 'mq'])
      expect(findMate(host.live(), 'mq')!.label).toBe('Rotating 1')
    })

    it('refuses the whole paste when any id is not a live part', () => {
      const host = fakeHost({ kind: 'assembly', features: [] })
      host.knownPartIds = new Set(['d-a'])

      expect(() => runAssemblyOperation('paste_parts', INPUT, host))
        .toThrow(/^Part is not a live entry in this workspace$/)
      expect(host.applyOneShot).not.toHaveBeenCalled()
    })
  })

  // A sub-assembly is an ordinary add_part whose doc_id names an assembly. The
  // cycle rule is the only new refusal; the live-entry check widens to accept
  // the assembly set the page passes.
  describe('sub-assembly placement', () => {
    const names = (id: string) => ({ host: 'Robot', sub: 'Gripper', deep: 'Finger' })[id]

    it('accepts an assembly id that does not close a cycle', () => {
      const host = fakeHost({ kind: 'assembly', features: [] })
      host.knownPartIds = new Set()
      host.knownAssemblyIds = new Set(['sub'])
      host.references = {}
      host.assemblyDocId = 'host'
      host.nameOf = names

      runAssemblyOperation('add_part', { docId: 'sub', docRev: 0 }, host)

      expect(host.applyOneShot).toHaveBeenCalledTimes(1)
      expect(host.live().features?.[0].instance?.doc_id).toBe('sub')
    })

    it('refuses a direct cycle with the path by display name', () => {
      const host = fakeHost({ kind: 'assembly', features: [] })
      host.knownPartIds = new Set()
      host.knownAssemblyIds = new Set(['sub'])
      // The sub-assembly already contains the host, so host -> sub closes it.
      host.references = { sub: ['host'] }
      host.assemblyDocId = 'host'
      host.nameOf = names

      expect(() => runAssemblyOperation('add_part', { docId: 'sub', docRev: 0 }, host))
        .toThrow('Adding Gripper would make a circular assembly: Gripper > this assembly')
      expect(host.applyOneShot).not.toHaveBeenCalled()
    })

    it('names an indirect cycle path through every container', () => {
      const host = fakeHost({ kind: 'assembly', features: [] })
      host.knownPartIds = new Set()
      host.knownAssemblyIds = new Set(['deep'])
      host.references = { deep: ['sub'], sub: ['host'] }
      host.assemblyDocId = 'host'
      host.nameOf = names

      expect(() => runAssemblyOperation('add_part', { docId: 'deep', docRev: 0 }, host))
        .toThrow('Adding Finger would make a circular assembly: Finger > Gripper > this assembly')
    })

    it('a rebind to the assembly itself still refuses through the same rule', () => {
      const host = fakeHost()
      host.assemblyDocId = 'd-p1'

      expect(() => runAssemblyOperation('set_part_doc', { handle: 'p1', docId: 'd-p1' }, host))
        .toThrow(/^A part instance cannot point at the assembly it belongs to$/)
    })

    it('names unknown cycle members without their ids', () => {
      const host = fakeHost({ kind: 'assembly', features: [] })
      host.knownPartIds = new Set()
      host.knownAssemblyIds = new Set(['sub'])
      host.references = { deep: ['sub'], sub: ['host'] }
      host.assemblyDocId = 'host'
      host.nameOf = () => undefined

      let message = ''
      try {
        runAssemblyOperation('add_part', { docId: 'deep', docRev: 0 }, host)
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message).toBe(
        'Adding an unnamed assembly would make a circular assembly: an unnamed assembly > an unnamed assembly > this assembly',
      )
      expect(message).not.toContain('deep')
      expect(message).not.toContain('sub')
    })

    it('a rebind that closes an indirect cycle is refused', () => {
      const host = fakeHost()
      host.transforms = {}
      host.knownPartIds = new Set()
      host.knownAssemblyIds = new Set(['sub'])
      host.references = { sub: ['host'] }
      host.assemblyDocId = 'host'
      host.nameOf = names

      expect(() => runAssemblyOperation('set_part_doc', { handle: 'p1', docId: 'sub' }, host))
        .toThrow(/circular assembly/)
      expect(host.applySession).not.toHaveBeenCalled()
    })
  })
})

describe('set_builtin_visible refuses the assembly origin', () => {
  const doc: AssemblyDoc = {
    kind: 'assembly',
    features: [
      { id: ASSEMBLY_ORIGIN_ID, kind: 'origin' },
      { id: 'AssemblyTop', kind: 'plane' },
    ],
  }

  it('throws a named refusal from the pure mutation', () => {
    expect(() => setBuiltinVisible(doc, ASSEMBLY_ORIGIN_ID, true))
      .toThrow(AssemblyOriginAlwaysVisibleError)
    expect(() => setBuiltinVisible(doc, ASSEMBLY_ORIGIN_ID, true))
      .toThrow('The assembly origin is always shown')
  })

  it('refuses through the plan builder even when the document has no origin row', () => {
    const older: AssemblyDoc = { kind: 'assembly', features: [] }
    expect(() => planAssemblyOperation(
      'set_builtin_visible', { id: ASSEMBLY_ORIGIN_ID, visible: true }, { doc: older, transforms: {} },
    )).toThrow(AssemblyOriginAlwaysVisibleError)
  })

  it('still writes a plane', () => {
    const plan = planAssemblyOperation(
      'set_builtin_visible', { id: 'AssemblyTop', visible: true }, { doc, transforms: {} },
    )!
    expect(plan.changed).toBe(true)
    expect(plan.doc.features?.find(f => f.id === 'AssemblyTop')?.visible).toBe(true)
  })
})

describe('fixFirstPart', () => {
  const part = (docId: string, fixed?: boolean) => ({ docId, docRev: 1, ...(fixed !== undefined && { fixed }) })

  it('fixes only the first part entering an empty assembly', () => {
    expect(fixFirstPart(docWithInstances([]), [part('a'), part('b')])).toEqual([part('a', true), part('b')])
  })

  it('fixes nothing once the assembly holds a part, fixed or not', () => {
    const parts = [part('a'), part('b')]
    expect(fixFirstPart(docWithInstances(['left']), parts)).toEqual(parts)
  })

  it('keeps the value a part already states', () => {
    const parts = [part('a', false), part('b')]
    expect(fixFirstPart(docWithInstances([]), parts)).toEqual(parts)
  })

  it('leaves an empty list empty', () => {
    expect(fixFirstPart(docWithInstances([]), [])).toEqual([])
  })
})
