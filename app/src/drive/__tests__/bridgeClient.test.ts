// @vitest-environment node
//
// The browser bridge client: connection string parsing, auth frame, heartbeat,
// request/reply mapping onto the live surface, activity reporting and the
// server-pushed event frames.

import { describe, expect, it, vi } from 'vitest'
import {
  createBridgeClient,
  parseConnectionString,
  type BridgeActivity,
  type BridgeSocket,
  type BridgeWebSocketCtor,
} from '../bridgeClient'
import type { DriveSurface } from '../driveSurface'

class FakeSocket implements BridgeSocket {
  static instances: FakeSocket[] = []
  url: string
  readyState = 0
  sent: string[] = []
  closed = false
  onopen: ((event?: unknown) => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event?: { code?: number; reason?: string }) => void) | null = null
  onerror: ((event?: unknown) => void) | null = null

  constructor(url: string) {
    this.url = url
    FakeSocket.instances.push(this)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(_code?: number, _reason?: string): void {
    this.closed = true
    this.readyState = 3
  }

  open(): void {
    this.readyState = 1
    this.onopen?.()
  }

  serverSend(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }

  serverClose(code = 1006): void {
    this.readyState = 3
    this.onclose?.({ code })
  }

  sentFrames(): Array<Record<string, unknown>> {
    return this.sent.map(raw => JSON.parse(raw) as Record<string, unknown>)
  }
}

function fakeSurface() {
  let undo = 0
  let docHash = 'doc-hash-1'
  let authoredHash = 'authored-hash-1'
  const execute = vi.fn()
  const commands = vi.fn(() => [
    { id: 'undo', label: 'Undo', undoable: true, enabled: true },
  ])
  const guardedStep = vi.fn((step: unknown, expectedDocHash?: string | null, expectedAuthoredHash?: string | null) => {
    if (expectedAuthoredHash !== undefined && expectedAuthoredHash !== authoredHash) {
      return {
        index: 0,
        kind: 'mutation',
        id: 'rename_feature',
        ok: false,
        createdIds: [],
        error: { code: 'guard', message: 'authoredHash mismatch' },
      }
    }
    void step
    void expectedDocHash
    undo++
    docHash = `doc-hash-${undo + 1}`
    authoredHash = `authored-hash-${undo + 1}`
    return { index: 0, kind: 'mutation', id: 'rename_feature', ok: true, createdIds: ['m1'] }
  })
  const inspect = vi.fn(() => ({
    session: {
      docId: 'doc-1',
      docHash,
      authoredHash,
      dirty: undo > 0,
      featureCount: 1,
      rollback: null,
      editingFeatureId: null,
      history: { undo: Array.from({ length: undo }, (_, i) => `u${i}`), redo: [] },
      transactions: [],
      solve: { generation: 1, pending: false, running: false, lastError: null },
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
    },
    probe: { revision: 1, canvas: { x: 0, y: 0, width: 800, height: 600 }, camera: null, pickableCount: 0, handleCount: 0, settle: null },
  }))
  const idle = vi.fn(async () => undefined)
  const script = vi.fn(async () => ({ ok: true, steps: [] }))
  const surface = {
    commands,
    execute,
    script,
    guardedStep,
    inspect,
    idle,
    hitTest: vi.fn(),
    pickAt: vi.fn(),
    handles: vi.fn(),
    worldToScreen: vi.fn(),
    screenshot: vi.fn(),
    journal: vi.fn(),
    repro: vi.fn(),
    downloadRepro: vi.fn(),
  } as unknown as DriveSurface
  return { surface, execute, commands, guardedStep, inspect, idle, script }
}

function makeClient(surface: DriveSurface, onActivity?: (activity: BridgeActivity) => void) {
  const timer = { fn: null as null | (() => void), cleared: false }
  const setIntervalStub = ((fn: () => void) => {
    timer.fn = fn
    return 1
  }) as unknown as typeof setInterval
  const clearIntervalStub = (() => {
    timer.cleared = true
  }) as unknown as typeof clearInterval
  const client = createBridgeClient({
    WebSocket: FakeSocket as unknown as BridgeWebSocketCtor,
    surface: () => surface,
    href: () => 'http://localhost:5173/documents/doc-1',
    onActivity,
    setInterval: setIntervalStub,
    clearInterval: clearIntervalStub,
  })
  return { client, timer }
}

describe('connection string parsing', () => {
  it('parses the loopback connection string and keeps the token out of the ws URL', () => {
    const parsed = parseConnectionString('oversolved-agent://127.0.0.1:5123?token=abc123')
    expect(parsed).toMatchObject({ host: '127.0.0.1', port: 5123, token: 'abc123', wsUrl: 'ws://127.0.0.1:5123/ws' })
    expect(parsed.wsUrl).not.toContain('abc123')
    expect(parseConnectionString('oversolved-agent://localhost:6000?token=t').wsUrl).toBe('ws://localhost:6000/ws')
  })

  it('refuses wrong scheme, missing token, non-loopback host and out of range port with named errors', () => {
    const cases: Array<[string, RegExp]> = [
      ['http://127.0.0.1:5123?token=t', /scheme/],
      ['oversolved-agent://127.0.0.1:5123', /token/],
      ['oversolved-agent://127.0.0.1:5123?token=', /token/],
      ['oversolved-agent://192.168.1.5:5123?token=t', /loopback/],
      ['oversolved-agent://127.0.0.1:0?token=t', /port/],
      ['oversolved-agent://127.0.0.1:70000?token=t', /port/],
      ['oversolved-agent://127.0.0.1?token=t', /port/],
      ['oversolved-agent://127.0.0.1:5123/path?token=t', /path/],
    ]
    for (const [input, expected] of cases) {
      expect(() => parseConnectionString(input)).toThrow(expected)
    }
  })
})

describe('bridge client transport', () => {
  it('sends the token only in the auth frame, drops it, and heartbeats without it', async () => {
    FakeSocket.instances = []
    const { surface, inspect } = fakeSurface()
    const { client, timer } = makeClient(surface)
    const connecting = client.connect('oversolved-agent://127.0.0.1:5123?token=super-secret-token')
    const socket = FakeSocket.instances[0]
    expect(socket.url).toBe('ws://127.0.0.1:5123/ws')
    expect(socket.url).not.toContain('super-secret-token')
    socket.open()
    const auth = socket.sentFrames()[0]
    expect(auth).toEqual({
      kind: 'auth',
      token: 'super-secret-token',
      url: 'http://localhost:5173/documents/doc-1',
    })
    socket.serverSend({ kind: 'registered', tabId: 'tab_1_abcd' })
    await expect(connecting).resolves.toEqual({ tabId: 'tab_1_abcd', docId: 'doc-1' })
    expect(inspect).toHaveBeenCalled()
    expect(timer.fn).not.toBeNull()
    timer.fn?.()
    const heartbeat = socket.sentFrames().at(-1)!
    expect(heartbeat).toEqual({ kind: 'heartbeat' })
    expect(JSON.stringify(heartbeat)).not.toContain('super-secret-token')
    client.disconnect()
    expect(timer.cleared).toBe(true)
    expect(socket.closed).toBe(true)
  })

  it('rejects the connect when authentication closes the socket and never echoes the token', async () => {
    FakeSocket.instances = []
    const { surface } = fakeSurface()
    const { client } = makeClient(surface)
    const connecting = client.connect('oversolved-agent://127.0.0.1:5123?token=super-secret-token')
    const socket = FakeSocket.instances[0]
    socket.open()
    socket.serverClose(1008)
    await expect(connecting).rejects.toThrow(/closed before registration/)
    try {
      await connecting
    } catch (e) {
      expect(String(e)).not.toContain('super-secret-token')
    }
  })

  it('maps allowed methods to the surface and rejects the forbidden ones', async () => {
    FakeSocket.instances = []
    const { surface, execute, commands, guardedStep, idle } = fakeSurface()
    const activities: BridgeActivity[] = []
    const { client } = makeClient(surface, activity => activities.push(activity))
    const connecting = client.connect('oversolved-agent://127.0.0.1:5123?token=t')
    const socket = FakeSocket.instances[0]
    socket.open()
    socket.serverSend({ kind: 'registered', tabId: 'tab_1_abcd' })
    await connecting
    activities.length = 0
    socket.sent.length = 0

    socket.serverSend({ kind: 'request', id: 'r1', method: 'inspect', args: {} })
    let reply = socket.sentFrames().at(-1)!
    expect(reply).toMatchObject({ kind: 'reply', id: 'r1', ok: true })
    expect(commands).not.toHaveBeenCalled()
    expect(activities.map(a => `${a.tool}:${a.kind}`)).toEqual(['live_inspect:start', 'live_inspect:complete'])

    socket.serverSend({ kind: 'request', id: 'r2', method: 'commands', args: {} })
    reply = socket.sentFrames().at(-1)!
    expect(reply).toMatchObject({ kind: 'reply', id: 'r2', ok: true })
    expect(commands).toHaveBeenCalledTimes(1)

    activities.length = 0
    socket.serverSend({
      kind: 'request',
      id: 'r3',
      method: 'guardedStep',
      args: {
        step: { mutation: { type: 'rename_feature', featureId: 'f1', label: 'x' } },
        expectedAuthoredHash: 'authored-hash-1',
      },
    })
    reply = socket.sentFrames().at(-1)!
    expect(reply).toMatchObject({
      kind: 'reply',
      id: 'r3',
      ok: true,
      result: {
        outcome: { ok: true, id: 'rename_feature', createdIds: ['m1'] },
        afterDocHash: 'doc-hash-2',
        afterAuthoredHash: 'authored-hash-2',
        undoEntries: 1,
      },
    })
    expect(guardedStep).toHaveBeenCalledTimes(1)
    expect(activities.at(-1)).toMatchObject({
      kind: 'complete',
      tool: 'live_run',
      steps: 1,
      undoEntries: 1,
      beforeHash: 'authored-hash-1',
      afterHash: 'authored-hash-2',
    })

    activities.length = 0
    socket.serverSend({
      kind: 'request',
      id: 'r4',
      method: 'guardedStep',
      args: {
        step: { mutation: { type: 'rename_feature', featureId: 'f1', label: 'x' } },
        expectedAuthoredHash: 'stale',
      },
    })
    reply = socket.sentFrames().at(-1)!
    expect(reply).toMatchObject({ kind: 'reply', id: 'r4', ok: true, result: { outcome: { ok: false } } })
    expect(activities.at(-1)).toMatchObject({ kind: 'refused', tool: 'live_run', undoEntries: 0 })

    socket.serverSend({ kind: 'request', id: 'r5', method: 'idle', args: {} })
    await Promise.resolve()
    expect(idle).toHaveBeenCalledTimes(1)

    socket.serverSend({ kind: 'request', id: 'r6', method: 'execute', args: { id: 'undo' } })
    reply = socket.sentFrames().at(-1)!
    expect(reply).toMatchObject({ kind: 'reply', id: 'r6', ok: false })
    expect(String(reply.error)).toContain('execute')
    expect(execute).not.toHaveBeenCalled()

    for (const denied of ['hitTest', 'pickAt', 'screenshot', 'journal', 'repro', 'downloadRepro']) {
      socket.serverSend({ kind: 'request', id: `d-${denied}`, method: denied, args: {} })
      const deniedReply = socket.sentFrames().at(-1)!
      expect(deniedReply).toMatchObject({ kind: 'reply', ok: false })
    }

    activities.length = 0
    socket.serverSend({
      kind: 'event',
      name: 'activity',
      payload: { kind: 'refused', tool: 'live_run', tab: 'tab_1_abcd', error: 'guard: shared document' },
    })
    expect(activities).toEqual([
      { kind: 'refused', tool: 'live_run', tab: 'tab_1_abcd', error: 'guard: shared document' },
    ])
  })

  it('suppresses local activity for internal requests and forwards server activity events', async () => {
    FakeSocket.instances = []
    const { surface } = fakeSurface()
    const activities: BridgeActivity[] = []
    const { client } = makeClient(surface, activity => activities.push(activity))
    const connecting = client.connect('oversolved-agent://127.0.0.1:5123?token=t')
    const socket = FakeSocket.instances[0]
    socket.open()
    socket.serverSend({ kind: 'registered', tabId: 'tab_1_abcd' })
    await connecting
    activities.length = 0
    socket.sent.length = 0
    socket.serverSend({
      kind: 'request',
      id: 'i1',
      method: 'idle',
      args: {},
      call: { id: 'call_1', tool: 'live_run', steps: 2, internal: true },
    })
    await Promise.resolve()
    socket.serverSend({
      kind: 'request',
      id: 'i2',
      method: 'inspect',
      args: {},
      call: { id: 'call_1', tool: 'live_run', steps: 2, internal: true },
    })
    expect(activities).toEqual([])
    for (const kind of ['start', 'complete', 'refused', 'error'] as const) {
      socket.serverSend({
        kind: 'event',
        name: 'activity',
        payload: { kind, tool: 'live_run', tab: 'tab_1_abcd', steps: 2, undoEntries: 2 },
      })
    }
    expect(activities.map(activity => activity.kind)).toEqual(['start', 'complete', 'refused', 'error'])
    expect(activities.every(activity => activity.tool === 'live_run')).toBe(true)
  })

  it('rejects a script with a command step and routes mutation steps through guardedStep', async () => {
    FakeSocket.instances = []
    const { surface, guardedStep, script } = fakeSurface()
    const { client } = makeClient(surface)
    const connecting = client.connect('oversolved-agent://127.0.0.1:5123?token=t')
    const socket = FakeSocket.instances[0]
    socket.open()
    socket.serverSend({ kind: 'registered', tabId: 'tab_1_abcd' })
    await connecting
    socket.sent.length = 0

    socket.serverSend({
      kind: 'request',
      id: 's1',
      method: 'script',
      args: { steps: [{ command: 'undo' }] },
    })
    await Promise.resolve()
    let reply = socket.sentFrames().at(-1)!
    expect(reply).toMatchObject({ kind: 'reply', id: 's1', ok: false })
    expect(String(reply.error)).toMatch(/step 0.*command/)
    expect(script).not.toHaveBeenCalled()
    expect(guardedStep).not.toHaveBeenCalled()

    socket.serverSend({
      kind: 'request',
      id: 's2',
      method: 'script',
      args: {
        steps: [{ mutation: { type: 'rename_feature', featureId: 'f1', label: 'x' } }],
        expectedAuthoredHash: 'authored-hash-1',
      },
    })
    await new Promise(resolve => setTimeout(resolve, 5))
    reply = socket.sentFrames().find(frame => frame.id === 's2')!
    expect(reply).toMatchObject({ kind: 'reply', id: 's2', ok: true, result: { ok: true } })
    expect(script).not.toHaveBeenCalled()
    expect(guardedStep).toHaveBeenCalledTimes(1)
  })

  it('reports a thrown surface error as an error activity and reply', async () => {
    FakeSocket.instances = []
    const { surface, inspect } = fakeSurface()
    inspect.mockImplementation(() => {
      throw new Error('surface exploded')
    })
    const activities: BridgeActivity[] = []
    const { client } = makeClient(surface, activity => activities.push(activity))
    const connecting = client.connect('oversolved-agent://127.0.0.1:5123?token=t')
    const socket = FakeSocket.instances[0]
    socket.open()
    socket.serverSend({ kind: 'registered', tabId: 'tab_1_abcd' })
    await connecting
    activities.length = 0
    socket.serverSend({ kind: 'request', id: 'e1', method: 'inspect', args: {} })
    const reply = socket.sentFrames().at(-1)!
    expect(reply).toMatchObject({ kind: 'reply', id: 'e1', ok: false })
    expect(String(reply.error)).toContain('surface exploded')
    expect(activities.some(activity => activity.kind === 'error')).toBe(true)
  })
})
