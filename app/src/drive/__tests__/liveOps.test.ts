// @vitest-environment node
//
// The pure live bridge operations against a fake tab transport: inspect,
// selection, commands, the live_run guards in order, the per-step hash chain
// and the tabs fan-out.

import { describe, it, expect } from 'vitest'
import {
  createLiveOps, type LiveCallContext, type LiveRequestResult, type LiveTabConnection,
  type LiveTabMethod, type LiveTabTransport,
} from '../liveOps'
import type { ScriptStepOutcome } from '../scriptRunner'

interface InspectionFixture {
  session: Record<string, unknown>
  editor: Record<string, unknown>
  probe?: Record<string, unknown>
}

interface InspectionOptions {
  docId?: string | null
  docHash?: string | null
  authoredHash?: string | null
  undo?: string[]
  editingFeatureId?: string | null
  transactions?: Array<{ id: string; kind: string }>
  solve?: Record<string, unknown>
  dirty?: boolean
  editor?: Record<string, unknown>
}

function inspection(overrides: InspectionOptions = {}): InspectionFixture {
  return {
    session: {
      docId: overrides.docId ?? 'doc-1',
      docHash: overrides.docHash ?? 'doc-hash-1',
      authoredHash: overrides.authoredHash ?? 'authored-hash-1',
      dirty: overrides.dirty ?? false,
      featureCount: 1,
      rollback: null,
      editingFeatureId: overrides.editingFeatureId ?? null,
      history: { undo: overrides.undo ?? [], redo: [] },
      transactions: overrides.transactions ?? [],
      solve: overrides.solve ?? { generation: 1, pending: false, running: false, lastError: null },
      validation: null,
      bodies: null,
    },
    editor: {
      normalSelection: [],
      hoveredSelectionId: null,
      hoveredVertexId: null,
      activeTool: null,
      activeFeatureId: null,
      editingFeatureId: null,
      rollbackPosition: null,
      drawPointCount: 0,
      dimensionPickCount: 0,
      activePickField: null,
      ...(overrides.editor ?? {}),
    },
    probe: { revision: 1, canvas: { x: 0, y: 0, width: 800, height: 600 }, camera: null, pickableCount: 0, handleCount: 0, settle: null },
  }
}

type Handler = (args: unknown, tabId: string) => unknown | Promise<unknown>

class FakeTransport implements LiveTabTransport {
  tabs = new Map<string, LiveTabConnection>()
  handlers = new Map<string, Partial<Record<LiveTabMethod, Handler>>>()
  requests: Array<{ tabId: string; method: LiveTabMethod; args: unknown; context?: LiveCallContext }> = []
  activity: Array<{ tabId: string | null; payload: Record<string, unknown> }> = []

  addTab(id: string, overrides: InspectionOptions = {}, url = `http://localhost:5173/${id}`): void {
    this.tabs.set(id, { id, url, connectedAt: 1, lastSeen: 2 })
    const state = {
      inspection: inspection(overrides),
    }
    this.handlers.set(id, {
      inspect: () => state.inspection,
      idle: () => null,
      commands: () => [{ id: 'undo', label: 'Undo', shortcut: 'mod+z', undoable: true, enabled: true }],
      guardedStep: args => {
        const step = (args as { step: { mutation: { type: string } } }).step
        const session = state.inspection.session as Record<string, unknown>
        const undo = ((session.history as { undo: string[] }).undo).concat(step.mutation.type)
        session.history = { undo, redo: [] }
        const count = undo.length
        session.docHash = `doc-hash-${count + 1}`
        session.authoredHash = `authored-hash-${count + 1}`
        const outcome: ScriptStepOutcome = {
          index: 0,
          kind: 'mutation',
          id: step.mutation.type,
          ok: true,
          createdIds: [`id-${count}`],
        }
        return {
          outcome,
          afterDocHash: session.docHash,
          afterAuthoredHash: session.authoredHash,
          undoEntries: 1,
        }
      },
    })
  }

  setHandler(tabId: string, method: LiveTabMethod, handler: Handler): void {
    const entry = this.handlers.get(tabId)
    if (entry) entry[method] = handler
  }

  setInspection(tabId: string, value: InspectionFixture): void {
    this.setHandler(tabId, 'inspect', () => value)
  }

  connectedTabs(): LiveTabConnection[] {
    return [...this.tabs.values()]
  }

  async request(
    tabId: string,
    method: LiveTabMethod,
    args: unknown,
    _timeoutMs?: number,
    context?: LiveCallContext,
  ): Promise<LiveRequestResult> {
    this.requests.push({ tabId, method, args, ...(context !== undefined && { context }) })
    if (!this.tabs.has(tabId)) return { ok: false, error: `tab "${tabId}" is not connected` }
    const handler = this.handlers.get(tabId)?.[method]
    if (handler === undefined) return { ok: false, error: `no handler for ${method}` }
    try {
      return { ok: true, result: await handler(args, tabId) }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  emitActivity(tabId: string | null, payload: Record<string, unknown>): void {
    this.activity.push({ tabId, payload })
  }
}

const STEPS = [
  { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'One' } },
  { mutation: { type: 'add_sketch', featureId: 'sk2', label: 'Two' } },
]

describe('liveOps read-only tools', () => {
  it('live_inspect calls idle first and returns inspect with hashes', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1', { docHash: 'dh', authoredHash: 'ah' })
    const ops = createLiveOps(transport)
    const reply = await ops.inspect('tab_1')
    expect(reply).toMatchObject({ ok: true, tab: 'tab_1' })
    expect((reply.session as Record<string, unknown>).docHash).toBe('dh')
    expect((reply.session as Record<string, unknown>).authoredHash).toBe('ah')
    expect(transport.requests.map(r => r.method)).toEqual(['idle', 'inspect'])
  })

  it('live_inspect refuses an unknown tab without a default', async () => {
    const transport = new FakeTransport()
    const ops = createLiveOps(transport)
    const reply = await ops.inspect('tab_missing')
    expect(reply).toMatchObject({ ok: false })
    expect(String(reply.error)).toContain('tab_missing')
    expect(transport.requests).toEqual([])
  })

  it('live_selection returns editor facts, hashes, solve and belongsTo', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1', {
      docHash: 'dh',
      authoredHash: 'ah',
      editor: {
        normalSelection: ['entity:sk1:l1'],
        hoveredSelectionId: 'entity:sk1:l1',
        activeTool: 'rect',
        drawPointCount: 2,
        activePickField: { featureId: 'f1', field: 'plane' },
      },
    })
    const ops = createLiveOps(transport)
    const reply = await ops.selection('tab_1')
    expect(reply).toMatchObject({
      ok: true,
      tab: 'tab_1',
      normalSelection: ['entity:sk1:l1'],
      hoveredSelectionId: 'entity:sk1:l1',
      activeTool: 'rect',
      drawPointCount: 2,
      activePickField: { featureId: 'f1', field: 'plane' },
      docHash: 'dh',
      authoredHash: 'ah',
      belongsTo: 'pick-field',
    })
    expect(reply.solve).toBeTruthy()
    expect(transport.requests.map(r => r.method)).toEqual(['idle', 'inspect'])
    expect(transport.requests.some(r => r.method === 'guardedStep' || r.method === 'script')).toBe(false)

    transport.setInspection('tab_1', inspection({ editor: { editingFeatureId: 'sk1' } }))
    const edit = await ops.selection('tab_1')
    expect(edit.belongsTo).toBe('edit')

    transport.setInspection('tab_1', inspection({ editingFeatureId: 'sk1' }))
    const sessionEdit = await ops.selection('tab_1')
    expect(sessionEdit.belongsTo).toBe('edit')
    expect(sessionEdit.editingFeatureId).toBe('sk1')

    transport.setInspection('tab_1', inspection({
      editingFeatureId: 'sk1',
      editor: { activePickField: { featureId: 'f1', field: 'plane' } },
    }))
    const pickWins = await ops.selection('tab_1')
    expect(pickWins.belongsTo).toBe('pick-field')
  })

  it('live_commands returns the live table with undoable preserved', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1')
    transport.setHandler('tab_1', 'commands', () => [
      { id: 'undo', label: 'Undo', undoable: true, enabled: true },
      { id: 'plain', label: 'Plain', undoable: false, enabled: 'disabled' },
    ])
    const ops = createLiveOps(transport)
    const reply = await ops.commands('tab_1')
    expect(reply).toMatchObject({
      ok: true,
      commands: [
        { id: 'undo', label: 'Undo', undoable: true, enabled: true },
        { id: 'plain', label: 'Plain', undoable: false, enabled: 'disabled' },
      ],
    })
  })
})

describe('liveOps live_tabs', () => {
  it('returns an empty list when no tab is connected', async () => {
    const ops = createLiveOps(new FakeTransport())
    expect(await ops.tabs()).toEqual({ ok: true, tabs: [] })
  })

  it('fans inspect out, marks shared docIds, and lists a stale tab from cache', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1', { docId: 'same' })
    transport.addTab('tab_2', { docId: 'same' })
    transport.addTab('tab_3', { docId: 'other', dirty: true, solve: { pending: true, running: false, generation: 2, lastError: null } })
    const ops = createLiveOps(transport, { tabsTimeoutMs: 15 })
    const reply = await ops.tabs()
    expect(reply.ok).toBe(true)
    const rows = reply.tabs as Array<Record<string, unknown>>
    expect(rows).toHaveLength(3)
    const first = rows.find(row => row.id === 'tab_1')!
    expect(first).toMatchObject({
      id: 'tab_1',
      url: 'http://localhost:5173/tab_1',
      docId: 'same',
      editor: 'part',
      dirty: false,
      sharedDoc: true,
      solve: { pending: false, running: false },
    })
    expect(rows.find(row => row.id === 'tab_2')!.sharedDoc).toBe(true)
    expect(rows.find(row => row.id === 'tab_3')!).toMatchObject({
      dirty: true,
      solve: { pending: true, running: false },
    })
    expect(rows.find(row => row.id === 'tab_3')!.sharedDoc).toBeUndefined()

    // Prime tab_3's last inspect, then make it hang so live_tabs lists it stale.
    const before = inspection({ docId: 'other', docHash: 'cached-dh' })
    transport.setInspection('tab_3', before)
    await ops.inspect('tab_3')
    transport.setHandler('tab_3', 'inspect', () => new Promise(() => undefined))
    const staleReply = await ops.tabs()
    const stale = (staleReply.tabs as Array<Record<string, unknown>>).find(row => row.id === 'tab_3')!
    expect(stale).toMatchObject({
      id: 'tab_3',
      url: 'http://localhost:5173/tab_3',
      docId: 'other',
      stale: true,
    })
    expect(stale.lastKnown).toMatchObject({ session: { docHash: 'cached-dh' } })
  })
})

describe('liveOps live_run guards', () => {
  it('refuses forbidden and malformed steps in the pre-scan, naming the index, before any guardedStep', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1')
    const ops = createLiveOps(transport)
    const cases: Array<[unknown, RegExp]> = [
      [{ command: 'undo' }, /step 1.*command/],
      [{ edit: 'open', featureId: 'sk1' }, /step 1.*edit/],
      [{ mutation: { type: 'import_step', featureId: 'im1', file: 'f1' } }, /step 1.*file/],
      [{ mutation: { type: 'import_step', featureId: 'im1', file_id: 'f1' } }, /step 1.*file_id/],
      [{ mutation: { type: 'import_step', featureId: 'im1', fileId: 'f1' } }, /step 1.*fileId/],
      [{ mutation: { type: 'add_fillet', featureId: 'fi1', edgeQuery: { selector: 'x' } } }, /step 1.*selector/],
      [{}, /step 1/],
      [{ mutation: null }, /step 1/],
    ]
    for (const [step, expected] of cases) {
      transport.requests = []
      const reply = await ops.run({
        tab: 'tab_1',
        steps: [{ mutation: { type: 'rename_feature', featureId: 'f1', label: 'ok' } }, step],
        expectedAuthoredHash: 'authored-hash-1',
      })
      expect(reply.ok).toBe(false)
      expect(String(reply.error)).toMatch(expected)
      expect((reply.steps as unknown[])).toEqual([])
      expect(transport.requests.some(request => request.method === 'guardedStep')).toBe(false)
    }
  })

  it('refuses a shared docId naming both tabs before any write', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1', { docId: 'shared' })
    transport.addTab('tab_2', { docId: 'shared' })
    const ops = createLiveOps(transport)
    const reply = await ops.run({ tab: 'tab_1', steps: STEPS, expectedAuthoredHash: 'authored-hash-1' })
    expect(reply.ok).toBe(false)
    expect(String(reply.error)).toContain('tab_1')
    expect(String(reply.error)).toContain('tab_2')
    expect(transport.requests.some(request => request.method === 'guardedStep')).toBe(false)
    expect(transport.activity.some(entry =>
      entry.tabId === 'tab_1'
      && entry.payload.kind === 'refused'
      && entry.payload.tool === 'live_run'
      && String(entry.payload.error).includes('tab_2'))).toBe(true)
  })

  it('refuses open edit, transaction, pick field, draw and dimension pick states', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1')
    const ops = createLiveOps(transport)
    const cases: Array<[InspectionOptions, RegExp]> = [
      [{ editingFeatureId: 'sk1' }, /edit is open/],
      [{ transactions: [{ id: 't1', kind: 'edit' }] }, /transaction/],
      [{ editor: { editingFeatureId: 'sk1' } }, /edit is open/],
      [{ editor: { activePickField: { featureId: 'f1', field: 'plane' } } }, /pick field/],
      [{ editor: { drawPointCount: 1 } }, /draw/],
      [{ editor: { dimensionPickCount: 1 } }, /dimension pick/],
    ]
    for (const [overrides, expected] of cases) {
      transport.setInspection('tab_1', inspection(overrides))
      transport.requests = []
      const reply = await ops.run({ tab: 'tab_1', steps: STEPS, expectedAuthoredHash: 'authored-hash-1' })
      expect(reply.ok).toBe(false)
      expect(String(reply.error)).toMatch(expected)
      expect(reply.undoEntries).toBe(0)
      expect(transport.requests.some(request => request.method === 'guardedStep')).toBe(false)
    }
  })

  it('requires an expected hash and refuses a mismatch before any step applies', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1')
    const ops = createLiveOps(transport)

    const missing = await ops.run({ tab: 'tab_1', steps: STEPS })
    expect(missing.ok).toBe(false)
    expect(String(missing.error)).toContain('expectedDocHash or expectedAuthoredHash')
    expect(transport.requests.some(request => request.method === 'guardedStep')).toBe(false)

    transport.requests = []
    const wrongDoc = await ops.run({ tab: 'tab_1', steps: STEPS, expectedDocHash: 'nope' })
    expect(wrongDoc.ok).toBe(false)
    expect(String(wrongDoc.error)).toMatch(/docHash/)
    expect(transport.requests.some(request => request.method === 'guardedStep')).toBe(false)

    transport.requests = []
    const wrongAuthored = await ops.run({ tab: 'tab_1', steps: STEPS, expectedAuthoredHash: 'nope' })
    expect(wrongAuthored.ok).toBe(false)
    expect(String(wrongAuthored.error)).toMatch(/authoredHash/)
    expect(transport.requests.some(request => request.method === 'guardedStep')).toBe(false)
  })

  it('runs a clean two-step run with live:true and no headless delta keys', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1', { docId: 'doc-1', docHash: 'doc-hash-1', authoredHash: 'authored-hash-1' })
    const ops = createLiveOps(transport)
    const reply = await ops.run({
      tab: 'tab_1',
      steps: STEPS,
      expectedDocHash: 'doc-hash-1',
      expectedAuthoredHash: 'authored-hash-1',
    })
    expect(reply).toMatchObject({
      ok: true,
      live: true,
      tab: 'tab_1',
      docId: 'doc-1',
      docHash: 'doc-hash-3',
      authoredHash: 'authored-hash-3',
      undoEntries: 2,
    })
    const steps = reply.steps as ScriptStepOutcome[]
    expect(steps).toHaveLength(2)
    expect(steps.every(step => step.ok)).toBe(true)
    expect(reply.session).toMatchObject({ solve: { pending: false, running: false } })
    expect(reply.editor).toBeTruthy()
    for (const key of ['features', 'featureDeltas', 'frames', 'curves']) {
      expect(key in reply).toBe(false)
    }
    // Every request from the server marks its call internal: the client must
    // not create per-request activity; the server emits one call-level pair.
    expect(transport.requests.every(request => request.context?.internal === true)).toBe(true)
    expect(transport.requests.every(request => request.context?.tool === 'live_run')).toBe(true)
    expect(transport.activity.map(entry => entry.payload.kind)).toEqual(['start', 'complete'])
    expect(transport.activity[0].payload).toMatchObject({ tool: 'live_run', tab: 'tab_1', steps: 2 })
    expect(transport.activity[1].payload).toMatchObject({
      kind: 'complete',
      tool: 'live_run',
      tab: 'tab_1',
      steps: 2,
      undoEntries: 2,
    })
  })

  it('chains each step on the baseline hashes captured after the previous step', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1', { docHash: 'doc-hash-1', authoredHash: 'authored-hash-1' })
    const ops = createLiveOps(transport)
    const reply = await ops.run({ tab: 'tab_1', steps: STEPS, expectedAuthoredHash: 'authored-hash-1' })
    expect(reply.ok).toBe(true)
    const guarded = transport.requests
      .filter(request => request.method === 'guardedStep')
      .map(request => request.args as Record<string, unknown>)
    expect(guarded).toHaveLength(2)
    expect(guarded[0]).toMatchObject({ expectedDocHash: 'doc-hash-1', expectedAuthoredHash: 'authored-hash-1' })
    expect(guarded[1]).toMatchObject({ expectedDocHash: 'doc-hash-2', expectedAuthoredHash: 'authored-hash-2' })
  })

  it('aborts mid-run on a guard refusal and returns the applied prefix and new hashes', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1', { docHash: 'doc-hash-1', authoredHash: 'authored-hash-1' })
    const ops = createLiveOps(transport)
    let currentAuthored = 'authored-hash-1'
    transport.setHandler('tab_1', 'guardedStep', (args, tabId) => {
      const expected = (args as { expectedAuthoredHash?: string }).expectedAuthoredHash
      const step = (args as { step: { mutation: { type: string } } }).step
      if (expected !== currentAuthored) {
        const outcome: ScriptStepOutcome = {
          index: 0,
          kind: 'mutation',
          id: step.mutation.type,
          ok: false,
          createdIds: [],
          error: { code: 'guard', message: `authoredHash mismatch: expected "${expected}", live "${currentAuthored}"` },
        }
        return outcome
      }
      const current = inspection({ docHash: 'doc-hash-2', authoredHash: 'authored-hash-2', undo: ['add_sketch'] })
      transport.setInspection(tabId, current)
      currentAuthored = 'authored-hash-2'
      // Simulate a human edit in the window after the guard check: the second
      // step's expected hash is now stale.
      if (step.mutation.type === 'add_sketch' && current.session.docHash === 'doc-hash-2') {
        currentAuthored = 'authored-hash-human'
      }
      const outcome: ScriptStepOutcome = {
        index: 0,
        kind: 'mutation',
        id: step.mutation.type,
        ok: true,
        createdIds: ['sk1'],
      }
      return outcome
    })
    const reply = await ops.run({ tab: 'tab_1', steps: STEPS, expectedAuthoredHash: 'authored-hash-1' })
    expect(reply.ok).toBe(false)
    expect(String(reply.error)).toContain('guard')
    const steps = reply.steps as ScriptStepOutcome[]
    expect(steps).toHaveLength(2)
    expect(steps[0].ok).toBe(true)
    expect(steps[1]).toMatchObject({ ok: false, error: { code: 'guard' } })
    expect(reply.authoredHash).toBe('authored-hash-2')
    expect(reply.undoEntries).toBe(1)
  })

  it('stops on a step ok:false unless continueOnError is set', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1', { docHash: 'doc-hash-1', authoredHash: 'authored-hash-1' })
    const ops = createLiveOps(transport)
    transport.setHandler('tab_1', 'guardedStep', args => {
      const step = (args as { step: { mutation: { type: string } } }).step
      return {
        index: 0,
        kind: 'mutation',
        id: step.mutation.type,
        ok: false,
        createdIds: [],
        error: { code: 'invalid-mutation', message: 'refused' },
      } satisfies ScriptStepOutcome
    })
    const stopped = await ops.run({ tab: 'tab_1', steps: STEPS, expectedAuthoredHash: 'authored-hash-1' })
    expect(stopped.ok).toBe(false)
    expect((stopped.steps as ScriptStepOutcome[])).toHaveLength(1)
    expect(transport.requests.filter(request => request.method === 'guardedStep')).toHaveLength(1)

    transport.requests = []
    const continued = await ops.run({
      tab: 'tab_1',
      steps: [
        { ...STEPS[0], continueOnError: true },
        STEPS[1],
      ],
      expectedAuthoredHash: 'authored-hash-1',
    })
    expect(continued.ok).toBe(false)
    expect((continued.steps as ScriptStepOutcome[])).toHaveLength(2)
    expect(transport.requests.filter(request => request.method === 'guardedStep')).toHaveLength(2)
  })

  it('aborts when a human edit lands during the post-step settle and keeps its undo out of the delta', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1', { docHash: 'doc-hash-1', authoredHash: 'authored-hash-1' })
    const ops = createLiveOps(transport)
    let idleCalls = 0
    const baseIdle = transport.handlers.get('tab_1')?.idle as Handler
    transport.setHandler('tab_1', 'idle', (args, tabId) => {
      idleCalls++
      // Guard 3 idle is call 1; the step 1 post-step settle is call 2.
      if (idleCalls === 2) {
        const current = baseInspectState(transport, tabId)
        const session = current.session as Record<string, unknown>
        session.docHash = 'doc-hash-human'
        session.authoredHash = 'authored-hash-human'
        session.dirty = true
        const history = session.history as { undo: string[]; redo: string[] }
        history.undo = [...history.undo, 'human edit']
      }
      return baseIdle(args, tabId)
    })
    const reply = await ops.run({ tab: 'tab_1', steps: STEPS, expectedAuthoredHash: 'authored-hash-1' })
    expect(reply.ok).toBe(false)
    expect(String(reply.error)).toMatch(/guard:.*settle/)
    expect((reply.steps as ScriptStepOutcome[])).toHaveLength(1)
    expect((reply.steps as ScriptStepOutcome[])[0].ok).toBe(true)
    expect(reply.docHash).toBe('doc-hash-human')
    expect(reply.authoredHash).toBe('authored-hash-human')
    // The human edit's undo entry is not counted; only the agent's step is.
    expect(reply.undoEntries).toBe(1)
  })

  it('also catches a human edit during the settle after the final step', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1', { docHash: 'doc-hash-1', authoredHash: 'authored-hash-1' })
    const ops = createLiveOps(transport)
    let idleCalls = 0
    const baseIdle = transport.handlers.get('tab_1')?.idle as Handler
    transport.setHandler('tab_1', 'idle', (args, tabId) => {
      idleCalls++
      // Guard 3 idle is call 1; step 1 post-settle idle is call 2; step 2
      // post-settle idle is call 3, where the human edit lands.
      if (idleCalls === 3) {
        const current = baseInspectState(transport, tabId)
        const session = current.session as Record<string, unknown>
        session.docHash = 'doc-hash-human'
        session.authoredHash = 'authored-hash-human'
        const history = session.history as { undo: string[]; redo: string[] }
        history.undo = [...history.undo, 'human edit']
      }
      return baseIdle(args, tabId)
    })
    const reply = await ops.run({ tab: 'tab_1', steps: STEPS, expectedAuthoredHash: 'authored-hash-1' })
    expect(reply.ok).toBe(false)
    expect(String(reply.error)).toMatch(/guard:.*settle/)
    expect((reply.steps as ScriptStepOutcome[])).toHaveLength(2)
    expect((reply.steps as ScriptStepOutcome[]).every(step => step.ok)).toBe(true)
    expect(reply.docHash).toBe('doc-hash-human')
    expect(reply.undoEntries).toBe(2)
  })

  it('checks guards in order: shared doc, then pre-scan, then hash mismatch, then open state', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1', { docId: 'same', docHash: 'doc-hash-1', authoredHash: 'authored-hash-1' })
    transport.addTab('tab_2', { docId: 'same', docHash: 'doc-hash-1', authoredHash: 'authored-hash-1' })
    const ops = createLiveOps(transport)
    const shared = await ops.run({
      tab: 'tab_1',
      steps: [{ command: 'undo' }],
      expectedAuthoredHash: 'wrong',
    })
    expect(String(shared.error)).toMatch(/same document|docId/)
    expect(String(shared.error)).not.toContain('command step')

    transport.tabs.delete('tab_2')
    transport.requests = []
    const preScan = await ops.run({
      tab: 'tab_1',
      steps: [{ command: 'undo' }],
      expectedAuthoredHash: 'wrong',
    })
    expect(String(preScan.error)).toMatch(/step 0.*command/)
    expect(String(preScan.error)).not.toContain('authoredHash')

    transport.requests = []
    const hashBeforeOpen = await ops.run({
      tab: 'tab_1',
      steps: STEPS,
      expectedAuthoredHash: 'wrong',
    })
    expect(String(hashBeforeOpen.error)).toContain('authoredHash')
    expect(String(hashBeforeOpen.error)).not.toContain('edit is open')
    transport.setInspection('tab_1', inspection({
      docHash: 'doc-hash-1',
      authoredHash: 'authored-hash-1',
      editingFeatureId: 'sk1',
    }))
    const openAfterHash = await ops.run({
      tab: 'tab_1',
      steps: STEPS,
      expectedAuthoredHash: 'authored-hash-1',
    })
    expect(String(openAfterHash.error)).toContain('edit is open')
  })

  it('returns the applied prefix when the tab disconnects mid-run', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1', { docHash: 'doc-hash-1', authoredHash: 'authored-hash-1' })
    const ops = createLiveOps(transport)
    let steps = 0
    const baseGuarded = transport.handlers.get('tab_1')?.guardedStep as Handler
    transport.setHandler('tab_1', 'guardedStep', (args, tabId) => {
      steps++
      if (steps === 2) throw new Error('tab "tab_1" disconnected')
      return baseGuarded(args, tabId)
    })
    const reply = await ops.run({ tab: 'tab_1', steps: STEPS, expectedAuthoredHash: 'authored-hash-1' })
    expect(reply.ok).toBe(false)
    expect(String(reply.error)).toContain('disconnected')
    const outcomes = reply.steps as ScriptStepOutcome[]
    expect(outcomes).toHaveLength(1)
    expect(outcomes[0].ok).toBe(true)
    expect(reply.docHash).toBe('doc-hash-2')
    expect(reply.authoredHash).toBe('authored-hash-2')
    expect(reply.undoEntries).toBe(1)
  })

  it('uses the long request timeout for the target and refuses on an unanswered other tab', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1', { docHash: 'doc-hash-1', authoredHash: 'authored-hash-1' })
    const ops = createLiveOps(transport, { tabsTimeoutMs: 10, requestTimeoutMs: 120 })
    const slowTarget = transport.handlers.get('tab_1')?.inspect as Handler
    transport.setHandler('tab_1', 'inspect', async (args, tabId) => {
      await new Promise(resolve => setTimeout(resolve, 25))
      return slowTarget(args, tabId)
    })
    const ok = await ops.run({ tab: 'tab_1', steps: STEPS, expectedAuthoredHash: 'authored-hash-1' })
    expect(ok.ok).toBe(true)

    transport.addTab('tab_2', { docId: 'doc-2', docHash: 'd', authoredHash: 'a' })
    transport.setHandler('tab_2', 'inspect', () => new Promise(() => undefined))
    transport.requests = []
    const refused = await ops.run({ tab: 'tab_1', steps: STEPS, expectedAuthoredHash: 'authored-hash-3' })
    expect(refused.ok).toBe(false)
    expect(String(refused.error)).toContain('tab_2')
    expect(String(refused.error)).toMatch(/stale|unknown/)
    expect(transport.requests.some(request => request.method === 'guardedStep')).toBe(false)
  })

  it('marks a timed-out tab stale and clears it on a successful reply', async () => {
    const transport = new FakeTransport()
    transport.addTab('tab_1', { docHash: 'doc-hash-1', authoredHash: 'authored-hash-1' })
    const ops = createLiveOps(transport, { requestTimeoutMs: 15 })
    transport.setHandler('tab_1', 'inspect', () => new Promise(() => undefined))
    const timedOut = await ops.selection('tab_1')
    expect(timedOut).toMatchObject({ ok: false, tab: 'tab_1', stale: true })
    transport.setInspection('tab_1', inspection({ docHash: 'doc-hash-1', authoredHash: 'authored-hash-1' }))
    const recovered = await ops.selection('tab_1')
    expect(recovered).toMatchObject({ ok: true, stale: false })
    const listed = await ops.tabs()
    const row = (listed.tabs as Array<Record<string, unknown>>)[0]
    expect(row.stale).toBe(false)
  })
})

function baseInspectState(transport: FakeTransport, tabId: string): InspectionFixture {
  const handler = transport.handlers.get(tabId)?.inspect as Handler | undefined
  if (handler === undefined) throw new Error('no inspect handler')
  return handler({}, tabId) as InspectionFixture
}
