// @vitest-environment node

import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  createDriveSurface, installDriveSurface, pickEditorFacts, summarizeInspection,
  type DriveCommandTable, type DriveEditorStateLike, type DriveSessionInspectionLike, type DriveSurfaceDeps,
} from '../driveSurface'
import { okResult, type Result } from '@/session/result'
import type { Mutation, PartDoc, SketchData } from '@/types/cad'
import { createDocSession } from '@/session/DocSession'
import { createFakeSolveScheduler } from '@/session/__tests__/fakeSolveScheduler'
import { cloneDocForUndo } from '@/utils/yamlMutations/undoSnapshot'
import {
  publishProbeCamera, publishProbeCanvas, replaceProbeSource, resetSceneProbeStore,
  setProbePickResolver,
} from '@/picking'
import type { ProbeCamera } from '@/picking'

// Maps world x in [-400, 400], y in [-300, 300] onto the 800x600 canvas, the
// same fixture the probe store suite uses.
const CAMERA: ProbeCamera = {
  position: [0, 0, 0],
  orientation: [0, 0, 0, 1],
  zoom: 1,
  projectionMatrix: [
    1 / 400, 0, 0, 0,
    0, 1 / 300, 0, 0,
    0, 0, -1 / 500, 0,
    0, 0, 0, 1,
  ],
}

function editorState(overrides: Partial<DriveEditorStateLike> = {}): DriveEditorStateLike {
  return {
    normalSelection: new Set<string>(),
    hoveredSelectionId: null,
    hoveredVertexId: null,
    activeTool: null,
    activeFeatureId: null,
    editingFeatureId: null,
    rollbackPosition: null,
    drawPoints: [],
    dimensionPicks: [],
    activePickField: null,
    ...overrides,
  }
}

function sessionInspection(overrides: Partial<DriveSessionInspectionLike> = {}): DriveSessionInspectionLike {
  return {
    docId: 'doc-1',
    dirty: false,
    featureCount: 2,
    rollback: null,
    editingFeatureId: null,
    history: { undo: ['add rect'], redo: [] },
    transactions: [],
    solve: { generation: 3, pending: false, running: false, lastError: null },
    ...overrides,
  }
}

function fakeRegistry(): DriveCommandTable {
  return {
    enabled: (id) => (id === 'fail' ? 'not enabled in test' : true),
    execute: (id) => {
      if (id === 'boom') throw new Error('executor blew up')
      if (id === 'fail') return { ok: false, code: 'unknown-command', message: 'nope' }
      return okResult(['created-1'])
    },
  }
}

function deps(overrides: Partial<DriveSurfaceDeps> = {}): DriveSurfaceDeps {
  return {
    registry: fakeRegistry(),
    specs: [
      { id: 'ok', label: 'Okay' },
      { id: 'fail', label: 'Failing', shortcut: 'x' },
    ],
    inspectSession: () => sessionInspection(),
    editorState: () => editorState(),
    idle: () => Promise.resolve(),
    // The probe settle after a solve waits for rendered frames; these tests are
    // about the bridge's answers, not the wait.
    nextFrame: () => Promise.resolve(),
    ...overrides,
  }
}

beforeEach(() => {
  resetSceneProbeStore()
})

describe('drive surface', () => {
  it('lists the spec table with the live enabled verdict', () => {
    const surface = createDriveSurface(deps())
    expect(surface.commands()).toEqual([
      { id: 'ok', label: 'Okay', enabled: true },
      { id: 'fail', label: 'Failing', shortcut: 'x', enabled: 'not enabled in test' },
    ])
  })

  it('returns Results from execute and never throws', () => {
    const surface = createDriveSurface(deps())
    expect(surface.execute('ok')).toEqual({ ok: true, createdIds: ['created-1'] })
    expect(surface.execute('fail')).toEqual({ ok: false, code: 'unknown-command', message: 'nope' })
    const boom = surface.execute('boom')
    expect(boom.ok).toBe(false)
    expect(boom).toMatchObject({ code: 'bridge-error' })
  })

  it('runs a script through the registry, settling after each step', async () => {
    const idle = vi.fn(() => Promise.resolve())
    const surface = createDriveSurface(deps({ idle }))
    const outcome = await surface.script([{ command: 'ok' }, { command: 'fail' }])
    expect(idle).toHaveBeenCalledTimes(2)
    expect(outcome.ok).toBe(false)
    expect(outcome.steps.map(s => s.id)).toEqual(['ok', 'fail'])
  })

  it('answers no-document when the mutation adapter has no document to apply to', async () => {
    const surface = createDriveSurface(deps({ executeMutation: () => null }))
    const outcome = await surface.script([{ mutation: { type: 'rename_feature', featureId: 'f1', label: 'x' } }])
    expect(outcome.ok).toBe(false)
    expect(outcome.steps[0].error).toMatchObject({ code: 'no-document' })
  })

  it('refuses headless edit-session steps at the browser bridge', async () => {
    const surface = createDriveSurface(deps())
    const outcome = await surface.script([{ edit: 'open', featureId: 'f1' }])
    expect(outcome.ok).toBe(false)
    expect(outcome.steps[0]).toMatchObject({
      kind: 'edit',
      id: 'open_edit',
      ok: false,
      error: { code: 'unsupported' },
    })
  })

  it('routes mutation steps to the mutation executor', async () => {
    const seen: Mutation[] = []
    const surface = createDriveSurface(deps({
      executeMutation: (m) => { seen.push(m); return okResult(['m1']) as Result },
    }))
    const outcome = await surface.script([{ mutation: { type: 'rename_feature', featureId: 'f1', label: 'x' } }])
    expect(outcome.ok).toBe(true)
    expect(seen).toEqual([{ type: 'rename_feature', featureId: 'f1', label: 'x' }])
    expect(outcome.steps[0].createdIds).toEqual(['m1'])
  })

  it('refuses doc-aware value errors at the bridge before the executor runs', async () => {
    const seen: Mutation[] = []
    const doc: PartDoc = {
      version: 1,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        entities: [{ id: 'l1', kind: 'line' }],
        initial: { l1: [0, 0, 10, 0] },
      }],
    }
    const surface = createDriveSurface(deps({
      doc: () => doc,
      executeMutation: (m) => { seen.push(m); return okResult() },
    }))
    const duplicate = await surface.script([{
      mutation: { type: 'add_entity', featureId: 'sk1', kind: 'line', params: [0, 0, 5, 5], entityId: 'l1' },
    }])
    expect(duplicate.steps[0]).toMatchObject({ ok: false, error: { code: 'invalid-mutation' } })
    const ghost = await surface.script([{ mutation: { type: 'delete', targets: ['entity:sk1:ghost'] } }])
    expect(ghost.steps[0]).toMatchObject({ ok: false, error: { code: 'unknown-target' } })
    expect(seen).toEqual([])
  })

  it('fails mutation steps when no mutation executor was wired', async () => {
    const surface = createDriveSurface(deps())
    const outcome = await surface.script([{ mutation: { type: 'rename_feature', featureId: 'f1', label: 'x' } }])
    expect(outcome.ok).toBe(false)
    expect(outcome.steps[0].error?.code).toBe('bridge-error')
  })

  it('refuses an unknown mutation at the bridge and never calls the executor', async () => {
    const seen: Mutation[] = []
    const surface = createDriveSurface(deps({
      executeMutation: (m) => { seen.push(m); return okResult() },
    }))
    const outcome = await surface.script([{ mutation: { type: 'add_fillett' } as unknown as Mutation }])
    expect(outcome.ok).toBe(false)
    expect(outcome.steps).toHaveLength(1)
    expect(outcome.steps[0].error?.code).toBe('unknown-mutation')
    expect(seen).toEqual([])
  })

  it('refuses prototype-key mutation types and malformed steps at the bridge', async () => {
    const seen: Mutation[] = []
    const surface = createDriveSurface(deps({
      executeMutation: (m) => { seen.push(m); return okResult() },
    }))
    for (const type of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
      const outcome = await surface.script([{ mutation: { type } as unknown as Mutation }])
      expect(outcome.steps[0].error?.code).toBe('unknown-mutation')
    }
    for (const step of [{}, { mutation: null }]) {
      const outcome = await surface.script([step as never])
      expect(outcome.steps[0]).toMatchObject({
        index: 0,
        ok: false,
        error: { code: 'invalid-mutation' },
      })
    }
    for (const step of [{ command: 123 }, { command: '' }]) {
      const outcome = await surface.script([step as never])
      expect(outcome.steps[0]).toMatchObject({
        ok: false,
        error: { code: 'invalid-step' },
      })
    }
    expect(seen).toEqual([])
  })

  it('summarizes the session inspection and drops the mesh payload', () => {
    const summary = summarizeInspection(sessionInspection({
      bodies: { b1: { mesh: new Float32Array([1, 2]) }, b2: {} },
      validation: { level: 2, passed: true, fp_only: true, diffs: { x: 1 } },
    }))
    expect(summary.bodies).toEqual({ count: 2, ids: ['b1', 'b2'] })
    expect(summary.validation).toEqual({ level: 2, passed: true, fp_only: true })
    expect(JSON.parse(JSON.stringify(summary))).toEqual(summary)
  })

  it('inspects session, editor and probe facts as one JSON-safe object', () => {
    publishProbeCamera(CAMERA)
    publishProbeCanvas(800, 600)
    replaceProbeSource('test', [{
      pickKey: 'vertex:F1:e1:start',
      entityKey: 'vertex:F1:e1:start',
      layer: 'sketchVertex',
      kind: 'point',
      points: [[0, 0, 0]],
    }])
    const surface = createDriveSurface(deps({
      editorState: () => editorState({
        normalSelection: new Set(['entity:F1:e1']),
        activeTool: 'rect',
        drawPoints: [1, 2],
        activePickField: { featureId: 'F1', field: 'plane' },
      }),
    }))
    const inspection = surface.inspect()
    expect(inspection.session.featureCount).toBe(2)
    expect(inspection.editor.normalSelection).toEqual(['entity:F1:e1'])
    expect(inspection.editor.drawPointCount).toBe(2)
    expect(inspection.editor.activePickField).toEqual({ featureId: 'F1', field: 'plane' })
    expect(inspection.probe.canvas).toEqual({ x: 0, y: 0, width: 800, height: 600 })
    expect(inspection.probe.pickableCount).toBe(1)
    // Node has no document, so the handle scan contributes nothing; the one
    // GL pickable above is the whole handle set here.
    expect(inspection.probe.handleCount).toBe(1)
    // The whole readout round-trips through JSON unchanged.
    expect(JSON.parse(JSON.stringify(inspection))).toEqual(inspection)
  })

  it('answers hitTest, handles and worldToScreen from the live probe', () => {
    publishProbeCamera(CAMERA)
    publishProbeCanvas(800, 600)
    replaceProbeSource('test', [{
      pickKey: 'vertex:F1:e1:start',
      entityKey: 'vertex:F1:e1:start',
      layer: 'sketchVertex',
      kind: 'point',
      points: [[0, 0, 0]],
    }])
    const surface = createDriveSurface(deps())
    // World origin projects to the canvas centre (400, 300).
    expect(surface.worldToScreen([[0, 0, 0]])).toEqual([[400, 300]])
    expect(surface.hitTest(400, 300).map(h => h.pickKey)).toEqual(['vertex:F1:e1:start'])
    expect(surface.hitTest(10, 10)).toEqual([])
    const handles = surface.handles('vertex:')
    expect(handles).toHaveLength(1)
    expect(handles[0]).toMatchObject({ kind: 'gl', handle: 'vertex:F1:e1:start', aim: [400, 300] })
  })

  it('reports the canvas client origin beside its size', () => {
    publishProbeCanvas(800, 600, 32, 64)
    const inspection = createDriveSurface(deps()).inspect()
    expect(inspection.probe.canvas).toEqual({ x: 32, y: 64, width: 800, height: 600 })
  })

  it('answers pickAt from the registered resolver and null without one', () => {
    const surface = createDriveSurface(deps())
    expect(surface.pickAt(400, 300)).toBeNull()

    const resolveAll = vi.fn(() => ([
      { id: 3, layer: 'face', entityKey: 'face@top', pickKey: 'f1/b1#face#1', distancePx: 1 },
    ]))
    setProbePickResolver({
      measure: () => ({ cssWidth: 800, cssHeight: 600, bufferWidth: 1600, bufferHeight: 1200 }),
      resolveAll,
    })
    expect(surface.pickAt(400, 300)).toEqual([
      { id: 3, pickKey: 'f1/b1#face#1', entityKey: 'face@top', layer: 'face', distanceDevicePx: 1 },
    ])
    // The bridge hands the resolver DEVICE pixels; the caller works in CSS.
    expect(resolveAll).toHaveBeenCalledWith({ x: 800, y: 600 })
  })

  it('waits out the probe republish after a solve and reports the settle', async () => {
    let frames = 0
    const surface = createDriveSurface(deps({
      idle: () => Promise.resolve(),
      nextFrame: () => {
        frames++
        // The viewport's registration effect lands on the second frame.
        if (frames === 2) {
          replaceProbeSource('face:f1/b1', [{
            pickKey: 'f1/b1#face#0',
            entityKey: 'face@top',
            layer: 'face',
            kind: 'point',
            points: [[0, 0, 0]],
          }])
        }
        return Promise.resolve()
      },
    }))
    await surface.idle()
    const settle = surface.inspect().probe.settle
    expect(settle).toMatchObject({ republished: true, frames: 2 })
    // No pipeline in this host: "no pick pass" rather than "clean".
    expect(settle?.pickBufferClean).toBeNull()
    expect(settle?.revision).toBe(surface.inspect().probe.revision)
  })

  it('exposes the journal and writes a repro through the download seam', () => {
    const entry = {
      kind: 'mutation' as const,
      payload: { type: 'toggle_plane_visibility' as const },
      label: 'toggle plane visibility \u00e9',
      docHashBefore: 'a',
      docHashAfter: 'b',
      mintIndex: 0,
      at: 7,
    }
    const repro = { kind: 'oversolved-repro' as const, version: 1 as const, docHash: 'a', doc: { n: 0 }, seed: 1234, warnings: [], journal: [entry] }
    const downloads: Array<{ filename: string; text: string }> = []
    const surface = createDriveSurface(deps({
      journal: {
        repro: () => repro,
        download: (filename, text) => downloads.push({ filename, text }),
      },
    }))
    expect(surface.journal()).toEqual([entry])
    expect(surface.repro()).toEqual(repro)
    const result = surface.downloadRepro('my-repro.json')
    // The label carries a two-byte character, so the reported count is the
    // UTF-8 byte length, not the code-unit length.
    const byteLength = new TextEncoder().encode(downloads[0].text).byteLength
    expect(result).toEqual({ ok: true, filename: 'my-repro.json', bytes: byteLength })
    expect(byteLength).toBeGreaterThan(downloads[0].text.length)
    expect(downloads).toHaveLength(1)
    expect(JSON.parse(downloads[0].text)).toEqual(repro)
  })

  it('reports an empty journal instead of downloading nothing', () => {
    const surface = createDriveSurface(deps({ journal: { repro: () => null } }))
    expect(surface.journal()).toEqual([])
    expect(surface.repro()).toBeNull()
    const result = surface.downloadRepro()
    expect(result.ok).toBe(false)
    expect(result).toMatchObject({ code: 'bridge-error' })
  })

  it('reports docHash and authoredHash in inspect only when supplied', () => {
    const withHashes = createDriveSurface(deps({
      inspectSession: () => sessionInspection({ docHash: 'doc-hash', authoredHash: 'authored-hash' }),
    }))
    expect(withHashes.inspect().session).toMatchObject({
      docHash: 'doc-hash',
      authoredHash: 'authored-hash',
    })
    for (const value of [null, undefined]) {
      const surface = createDriveSurface(deps({
        inspectSession: () => sessionInspection({ docHash: value, authoredHash: value }),
      }))
      const session = surface.inspect().session
      expect('docHash' in session).toBe(false)
      expect('authoredHash' in session).toBe(false)
    }
    const summary = summarizeInspection(sessionInspection({ docHash: 'd', authoredHash: null }))
    expect(summary.docHash).toBe('d')
    expect('authoredHash' in summary).toBe(false)
  })

  it('reports undoable whenever the spec carries the boolean, including false', () => {
    const surface = createDriveSurface(deps({
      specs: [
        { id: 'yes', label: 'Yes', undoable: true },
        { id: 'no', label: 'No', undoable: false },
        { id: 'plain', label: 'Plain' },
      ],
    }))
    const rows = surface.commands()
    expect(rows.find(row => row.id === 'yes')).toMatchObject({ undoable: true })
    expect(rows.find(row => row.id === 'no')).toMatchObject({ undoable: false })
    expect('undoable' in rows.find(row => row.id === 'plain')!).toBe(false)
  })

  it('guardedStep refuses hash mismatches and open edits without touching the document', () => {
    const seen: Mutation[] = []
    const base = {
      docHash: 'doc-1',
      authoredHash: 'auth-1',
    }
    const surfaceWith = (overrides: Partial<DriveSurfaceDeps> = {}) => createDriveSurface(deps({
      inspectSession: () => sessionInspection(base),
      executeMutation: mutation => { seen.push(mutation); return okResult(['created']) },
      ...overrides,
    }))
    const mutation = { mutation: { type: 'rename_feature', featureId: 'f1', label: 'x' } }

    const mismatchDoc = surfaceWith().guardedStep(mutation, 'other-doc', 'auth-1')
    expect(mismatchDoc).toMatchObject({ ok: false, error: { code: 'guard' } })
    expect(mismatchDoc.error?.message).toContain('docHash mismatch')
    const mismatchAuthored = surfaceWith().guardedStep(mutation, 'doc-1', 'other-auth')
    expect(mismatchAuthored).toMatchObject({ ok: false, error: { code: 'guard' } })
    expect(mismatchAuthored.error?.message).toContain('authoredHash mismatch')
    const missing = surfaceWith().guardedStep(mutation)
    expect(missing.error?.message).toContain('requires expectedDocHash or expectedAuthoredHash')

    const openCases: Array<[Partial<DriveEditorStateLike>, Partial<DriveSessionInspectionLike>, RegExp]> = [
      [{}, { editingFeatureId: 'sk1' }, /edit is open/],
      [{ editingFeatureId: 'sk1' }, {}, /edit is open/],
      [{}, { transactions: [{ id: 't1', kind: 'edit' }] }, /transaction/],
      [{ activePickField: { featureId: 'f1', field: 'plane' } }, {}, /pick field/],
      [{ drawPoints: [{}] }, {}, /draw/],
      [{ dimensionPicks: [{}, {}] }, {}, /dimension pick/],
    ]
    for (const [editor, session, message] of openCases) {
      const surface = surfaceWith({
        inspectSession: () => sessionInspection({ ...base, ...session }),
        editorState: () => editorState(editor),
      })
      const outcome = surface.guardedStep(mutation, 'doc-1', 'auth-1')
      expect(outcome.ok).toBe(false)
      expect(outcome.error?.code).toBe('guard')
      expect(outcome.error?.message).toMatch(message)
    }
    expect(seen).toEqual([])
  })

  it('guardedStep refuses command, edit, file, selector and malformed steps through the shared classifier', () => {
    const seen: Mutation[] = []
    const surface = createDriveSurface(deps({
      inspectSession: () => sessionInspection({ docHash: 'doc-1', authoredHash: 'auth-1' }),
      executeMutation: mutation => { seen.push(mutation); return okResult() },
    }))
    const refusals: unknown[] = [
      { command: 'undo' },
      { edit: 'open', featureId: 'sk1' },
      { mutation: { type: 'import_step', featureId: 'im1', file: 'f1' } },
      { mutation: { type: 'import_dxf', featureId: 'im1', file_id: 'f1' } },
      { mutation: { type: 'add_fillet_edge', featureId: 'fi1', edgeQuery: { selector: 'x' } } },
      {},
      { mutation: null },
    ]
    for (const step of refusals) {
      const outcome = surface.guardedStep(step, 'doc-1', 'auth-1')
      expect(outcome.ok).toBe(false)
      expect(outcome.error?.code).toBeTruthy()
    }
    expect(seen).toEqual([])
  })

  it('guardedStep applies through the mutation executor in the same synchronous call', () => {
    const order: string[] = []
    const surface = createDriveSurface(deps({
      inspectSession: () => sessionInspection({ docHash: 'doc-1', authoredHash: 'auth-1' }),
      executeMutation: mutation => {
        order.push(`apply:${mutation.type}`)
        return okResult(['m1'])
      },
    }))
    const outcome = surface.guardedStep(
      { mutation: { type: 'rename_feature', featureId: 'f1', label: 'x' } },
      'doc-1',
      'auth-1',
    )
    order.push('after')
    expect(outcome).toMatchObject({ ok: true, createdIds: ['m1'], kind: 'mutation', id: 'rename_feature' })
    expect(order).toEqual(['apply:rename_feature', 'after'])
  })

  it('lands one undo entry per mutation step on a real DocSession-backed surface', async () => {
    const cell: { current: PartDoc } = {
      current: { version: 1, kind: 'part', features: [] } as PartDoc,
    }
    const solveResults: { current: Record<string, SketchData> } = { current: {} }
    const session = createDocSession({
      cloneDoc: cloneDocForUndo,
      doc: { get: () => cell.current, set: next => { cell.current = next as PartDoc } },
      solve: createFakeSolveScheduler<PartDoc>(),
      solveResults: { get: () => solveResults.current, set: next => { solveResults.current = next } },
      editorFacts: () => ({ editingFeatureId: null, rollbackPosition: null }),
      dirtyFacts: () => ({ dirty: false, saves: 0, savedHash: null }),
    })
    const surface = createDriveSurface(deps({
      inspectSession: () => ({
        ...session.inspect(),
        docHash: session.docHash(),
        authoredHash: session.authoredHash(),
      }),
      idle: () => Promise.resolve(),
      executeMutation: mutation => session.execute(mutation),
    }))
    expect(surface.inspect().session.history.undo).toHaveLength(0)
    const outcome = await surface.script([
      { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'One' } },
      { mutation: { type: 'add_sketch', featureId: 'sk2', label: 'Two' } },
    ])
    expect(outcome.ok).toBe(true)
    expect(surface.inspect().session.history.undo).toHaveLength(2)
    expect(surface.inspect().session.docHash).toMatch(/^[0-9a-f]+$/)
    expect(surface.inspect().session.authoredHash).toMatch(/^[0-9a-f]+$/)
  })

  it('guardedStep lands one undo entry per call on a real DocSession and refuses without touching the document', () => {
    const cell: { current: PartDoc } = {
      current: { version: 1, kind: 'part', features: [] } as PartDoc,
    }
    const solveResults: { current: Record<string, SketchData> } = { current: {} }
    const session = createDocSession({
      cloneDoc: cloneDocForUndo,
      doc: { get: () => cell.current, set: next => { cell.current = next as PartDoc } },
      solve: createFakeSolveScheduler<PartDoc>(),
      solveResults: { get: () => solveResults.current, set: next => { solveResults.current = next } },
      editorFacts: () => ({ editingFeatureId: null, rollbackPosition: null }),
      dirtyFacts: () => ({ dirty: false, saves: 0, savedHash: null }),
    })
    const surface = createDriveSurface(deps({
      inspectSession: () => ({
        ...session.inspect(),
        docHash: session.docHash(),
        authoredHash: session.authoredHash(),
      }),
      idle: () => Promise.resolve(),
      executeMutation: mutation => session.execute(mutation),
    }))
    const firstAuthored = surface.inspect().session.authoredHash
    expect(firstAuthored).toBeTruthy()
    const first = surface.guardedStep(
      { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'One' } },
      undefined,
      firstAuthored,
    )
    expect(first.ok).toBe(true)
    expect(surface.inspect().session.history.undo).toHaveLength(1)
    const secondAuthored = surface.inspect().session.authoredHash
    const second = surface.guardedStep(
      { mutation: { type: 'add_sketch', featureId: 'sk2', label: 'Two' } },
      undefined,
      secondAuthored,
    )
    expect(second.ok).toBe(true)
    expect(surface.inspect().session.history.undo).toHaveLength(2)

    const beforeDoc = JSON.stringify(cell.current)
    const beforeHistory = surface.inspect().session.history.undo
    const refused = surface.guardedStep(
      { mutation: { type: 'add_sketch', featureId: 'sk3', label: 'Three' } },
      undefined,
      'stale-authored-hash',
    )
    expect(refused).toMatchObject({ ok: false, error: { code: 'guard' } })
    expect(JSON.stringify(cell.current)).toBe(beforeDoc)
    expect(surface.inspect().session.history.undo).toEqual(beforeHistory)
    expect(surface.inspect().session.history.undo).toHaveLength(2)
  })

  it('installs and uninstalls without stealing a successor surface', () => {
    const target: { __oversolved?: ReturnType<typeof createDriveSurface> } = {}
    const uninstall = installDriveSurface(deps(), target)
    const first = target.__oversolved
    expect(first).toBeDefined()
    const uninstallSecond = installDriveSurface(deps(), target)
    const second = target.__oversolved
    expect(second).not.toBe(first)
    // The stale uninstall must not clear the newer surface.
    uninstall()
    expect(target.__oversolved).toBe(second)
    uninstallSecond()
    expect(target.__oversolved).toBeUndefined()
  })
})

describe('pickEditorFacts', () => {
  it('extracts only the JSON-shaped subset', () => {
    const facts = pickEditorFacts(editorState({
      normalSelection: new Set(['a', 'b']),
      hoveredSelectionId: 'hover',
      dimensionPicks: [{}, {}],
    }))
    expect(facts).toEqual({
      normalSelection: ['a', 'b'],
      hoveredSelectionId: 'hover',
      hoveredVertexId: null,
      activeTool: null,
      activeFeatureId: null,
      editingFeatureId: null,
      rollbackPosition: null,
      drawPointCount: 0,
      dimensionPickCount: 2,
      activePickField: null,
    })
  })
})
