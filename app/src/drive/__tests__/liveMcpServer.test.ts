// @vitest-environment node
//
// The live MCP protocol surface and HTTP/WebSocket framing: the live tool
// table, the configurable createMcpServer seam, streamable HTTP sessions and
// SSE, the single harness lock, WebSocket auth/heartbeat, live_tabs fan-out
// and the shared live-step classifier.

import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { createMcpServer, type McpCadOps, type McpToolResult } from '../mcpServer'
import { LIVE_TOOLS } from '../liveMcpServer'
import { classifyLiveStep } from '../liveSteps'
import { startBridgeServer, type BridgeServer } from '../../../scripts/mcpBridgeServer'

const servers: BridgeServer[] = []

async function startServer(options: Partial<Parameters<typeof startBridgeServer>[0]> = {}): Promise<BridgeServer> {
  const server = await startBridgeServer({
    token: 'test-token-secret',
    port: 0,
    tabsTimeoutMs: 30,
    authTimeoutMs: 80,
    heartbeatIntervalMs: 20,
    heartbeatMisses: 3,
    ...options,
  })
  servers.push(server)
  return server
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
})

interface HttpResult {
  status: number
  headers: Headers
  text: string
  rpc: Record<string, unknown>
}

async function postMcp(
  server: BridgeServer,
  payload: unknown,
  options: { sessionId?: string; accept?: string; origin?: string } = {},
): Promise<HttpResult> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: options.accept ?? 'application/json',
  }
  if (options.sessionId !== undefined) headers['mcp-session-id'] = options.sessionId
  if (options.origin !== undefined) headers.origin = options.origin
  const res = await fetch(server.mcpUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  })
  const text = await res.text()
  let rpc: Record<string, unknown> = {}
  if (res.headers.get('content-type')?.includes('application/json')) {
    rpc = JSON.parse(text) as Record<string, unknown>
  } else if (res.headers.get('content-type')?.includes('text/event-stream')) {
    rpc = parseSseRpc(text)
  }
  return { status: res.status, headers: res.headers, text, rpc }
}

function parseSseRpc(text: string): Record<string, unknown> {
  const data = text
    .split('\n')
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice('data:'.length).trim())
    .join('\n')
  return JSON.parse(data) as Record<string, unknown>
}

async function initialize(server: BridgeServer, accept = 'application/json'): Promise<{ sessionId: string; rpc: Record<string, unknown> }> {
  const result = await postMcp(server, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } },
  }, { accept })
  const sessionId = result.headers.get('mcp-session-id') ?? ''
  expect(sessionId).not.toBe('')
  return { sessionId, rpc: result.rpc }
}

function rpcRequest(id: number, method: string, params?: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id, method, ...(params !== undefined && { params }) }
}

function toolContent(rpc: Record<string, unknown>): { text: string; isError?: boolean; content: Array<Record<string, unknown>> } {
  const result = rpc.result as { content: Array<Record<string, unknown>>; isError?: boolean }
  return {
    text: typeof result.content[0]?.text === 'string' ? result.content[0].text as string : '',
    ...(result.isError === true && { isError: true }),
    content: result.content,
  }
}

async function callTool(
  server: BridgeServer,
  sessionId: string,
  name: string,
  args: Record<string, unknown> = {},
  accept = 'application/json',
): Promise<{ payload: Record<string, unknown>; isError: boolean; rpc: Record<string, unknown> }> {
  const response = await postMcp(server, rpcRequest(1, 'tools/call', { name, arguments: args }), { sessionId, accept })
  const content = toolContent(response.rpc)
  return {
    payload: JSON.parse(content.text) as Record<string, unknown>,
    isError: content.isError === true,
    rpc: response.rpc,
  }
}

function connectTab(
  server: BridgeServer,
  options: { token?: string; origin?: string; url?: string; sendAuth?: boolean; authTimeoutMs?: number } = {},
): {
  ws: WebSocket
  frames: Array<Record<string, unknown>>
  waitFor: (predicate: (frame: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<Record<string, unknown>>
  closed: Promise<{ code: number; reason: string }>
} {
  const frames: Array<Record<string, unknown>> = []
  const waiters: Array<{ predicate: (frame: Record<string, unknown>) => boolean; resolve: (frame: Record<string, unknown>) => void }> = []
  const headers: Record<string, string> = {}
  if (options.origin !== undefined) headers.origin = options.origin
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { headers })
  const closed = new Promise<{ code: number; reason: string }>(resolve => {
    let settled = false
    const finish = (code: number, reason: string): void => {
      if (settled) return
      settled = true
      resolve({ code, reason })
    }
    ws.on('close', (code, reason) => finish(code, reason.toString()))
    ws.on('error', error => finish(1006, error instanceof Error ? error.message : String(error)))
  })
  ws.on('message', data => {
    const frame = JSON.parse(data.toString()) as Record<string, unknown>
    frames.push(frame)
    for (const waiter of [...waiters]) {
      if (waiter.predicate(frame)) {
        waiters.splice(waiters.indexOf(waiter), 1)
        waiter.resolve(frame)
      }
    }
  })
  const waitFor = (predicate: (frame: Record<string, unknown>) => boolean, timeoutMs = 1000): Promise<Record<string, unknown>> => {
    const existing = frames.find(predicate)
    if (existing !== undefined) return Promise.resolve(existing)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for frame')), timeoutMs)
      waiters.push({
        predicate,
        resolve: frame => {
          clearTimeout(timer)
          resolve(frame)
        },
      })
    })
  }
  if (options.sendAuth !== false) {
    ws.on('open', () => {
      ws.send(JSON.stringify({
        kind: 'auth',
        token: options.token ?? 'test-token-secret',
        url: options.url ?? 'http://localhost:5173/documents/doc-1',
      }))
    })
  }
  return { ws, frames, waitFor, closed }
}

async function waitForOpen(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.OPEN) return
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
  })
}

interface AutoTabOptions {
  docId?: string
  docHash?: string
  authoredHash?: string
  guardDelayMs?: number
  changeHashes?: boolean
  onGuard?: (index: number, args: Record<string, unknown>, tab: AutoTab) => 'reply' | 'close' | 'hang'
}

async function waitUntil(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

class AutoTab {
  ws: WebSocket
  state: { docId: string; docHash: string; authoredHash: string; undo: string[] }
  options: AutoTabOptions
  frames: Array<Record<string, unknown>> = []
  guardRequested = 0
  guardActive = 0
  maxGuardActive = 0

  constructor(server: BridgeServer, options: AutoTabOptions = {}) {
    this.options = options
    this.state = {
      docId: options.docId ?? 'doc-1',
      docHash: options.docHash ?? 'doc-hash-0',
      authoredHash: options.authoredHash ?? 'authored-hash-0',
      undo: [],
    }
    this.ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, {
      headers: { origin: 'http://localhost:5173' },
    })
    this.ws.on('message', data => {
      const frame = JSON.parse(data.toString()) as Record<string, unknown>
      this.frames.push(frame)
      if (frame.kind === 'request') this.handleRequest(frame)
    })
  }

  inspection(): Record<string, unknown> {
    return {
      session: {
        docId: this.state.docId,
        docHash: this.state.docHash,
        authoredHash: this.state.authoredHash,
        dirty: this.state.undo.length > 0,
        featureCount: this.state.undo.length,
        rollback: null,
        editingFeatureId: null,
        history: { undo: [...this.state.undo], redo: [] },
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
    }
  }

  reply(id: unknown, result: unknown): void {
    if (this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ kind: 'reply', id, ok: true, result }))
    }
  }

  handleRequest(frame: Record<string, unknown>): void {
    const id = frame.id
    const method = String(frame.method)
    const args = (typeof frame.args === 'object' && frame.args !== null ? frame.args : {}) as Record<string, unknown>
    if (method === 'inspect') {
      this.reply(id, this.inspection())
      return
    }
    if (method === 'idle') {
      this.reply(id, null)
      return
    }
    if (method === 'commands') {
      this.reply(id, [])
      return
    }
    if (method !== 'guardedStep') {
      this.reply(id, { ok: false, error: `unsupported ${method}` })
      return
    }
    const index = ++this.guardRequested
    this.guardActive++
    this.maxGuardActive = Math.max(this.maxGuardActive, this.guardActive)
    const decision = this.options.onGuard?.(index, args, this) ?? 'reply'
    const finish = (): void => {
      this.guardActive--
      if (decision === 'close') {
        this.ws.close()
        return
      }
      if (decision === 'hang') return
      const expectedDoc = args.expectedDocHash
      const expectedAuthored = args.expectedAuthoredHash
      const matches = (expectedDoc === undefined || expectedDoc === this.state.docHash)
        && (expectedAuthored === undefined || expectedAuthored === this.state.authoredHash)
      if (!matches) {
        this.reply(id, {
          outcome: {
            index: 0,
            kind: 'mutation',
            id: 'step',
            ok: false,
            createdIds: [],
            error: { code: 'guard', message: 'hash mismatch' },
          },
          afterDocHash: this.state.docHash,
          afterAuthoredHash: this.state.authoredHash,
          undoEntries: 0,
        })
        return
      }
      const step = (args.step ?? {}) as { mutation?: { type?: string } }
      const type = step.mutation?.type ?? 'mutation'
      this.state.undo.push(type)
      if (this.options.changeHashes !== false) {
        const count = this.state.undo.length
        this.state.docHash = `doc-hash-${count}`
        this.state.authoredHash = `authored-hash-${count}`
      }
      this.reply(id, {
        outcome: {
          index: 0,
          kind: 'mutation',
          id: type,
          ok: true,
          createdIds: [`created-${this.state.undo.length}`],
        },
        afterDocHash: this.state.docHash,
        afterAuthoredHash: this.state.authoredHash,
        undoEntries: 1,
      })
    }
    const delay = this.options.guardDelayMs ?? 0
    if (delay > 0) setTimeout(finish, delay)
    else finish()
  }

  async connect(): Promise<string> {
    if (this.ws.readyState !== WebSocket.OPEN) {
      await new Promise<void>((resolve, reject) => {
        const onOpen = (): void => {
          this.ws.off('error', onError)
          resolve()
        }
        const onError = (error: Error): void => {
          this.ws.off('open', onOpen)
          reject(error)
        }
        this.ws.once('open', onOpen)
        this.ws.once('error', onError)
      })
    }
    this.ws.send(JSON.stringify({
      kind: 'auth',
      token: 'test-token-secret',
      url: 'http://localhost:5173/documents/doc-1',
    }))
    await waitUntil(() => this.frames.some(frame => frame.kind === 'registered'))
    return String(this.frames.find(frame => frame.kind === 'registered')?.tabId)
  }

  close(): void {
    this.ws.close()
  }
}

describe('live MCP tool table and protocol seam', () => {
  it('lists exactly the five live tools and advertises no resources', async () => {
    const server = await startServer()
    const { sessionId, rpc: init } = await initialize(server)
    expect(init.result).toMatchObject({
      capabilities: { tools: {} },
      serverInfo: { name: 'oversolved-live-mcp' },
    })
    const list = await postMcp(server, rpcRequest(2, 'tools/list', {}), { sessionId })
    const tools = ((list.rpc.result as { tools: Array<{ name: string }> }).tools).map(tool => tool.name).sort()
    expect(tools).toEqual(['live_commands', 'live_inspect', 'live_run', 'live_selection', 'live_tabs'])
    for (const method of ['resources/list', 'resources/templates/list']) {
      const response = await postMcp(server, rpcRequest(3, method, {}), { sessionId })
      expect(response.rpc).toMatchObject({ error: { code: -32601 } })
    }
    const read = await postMcp(server, rpcRequest(4, 'resources/read', { uri: 'oversolved://doc/x' }), { sessionId })
    expect(read.rpc).toMatchObject({ error: { code: -32601 } })
    expect(LIVE_TOOLS.map(tool => tool.name).sort()).toEqual(tools)
  })

  it('preserves an image content block through a configured createMcpServer', async () => {
    const result: McpToolResult = {
      payload: { ok: true, docHash: 'cfg' },
      image: { data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    }
    const server = createMcpServer({} as McpCadOps, {
      tools: LIVE_TOOLS.filter(tool => tool.name === 'live_tabs'),
      dispatch: async () => result,
      resources: 'none',
    })
    const response = await server.handle(rpcRequest(1, 'tools/call', { name: 'live_tabs', arguments: {} }))
    const content = ((response as { result: { content: Array<Record<string, unknown>> } }).result).content
    expect(content).toHaveLength(2)
    expect(content[1]).toEqual({ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' })
  })

  it('the shared live-step classifier refuses command, edit, forbidden fields, selector and malformed steps', () => {
    const cases: Array<[unknown, string]> = [
      [{ command: 'undo' }, 'command-step'],
      [{ edit: 'open', featureId: 'sk1' }, 'edit-step'],
      [{ mutation: { type: 'add_sketch', file: 'f1' } }, 'unsupported-field'],
      [{ mutation: { type: 'add_sketch', file_id: 'f1' } }, 'unsupported-field'],
      [{ mutation: { type: 'add_sketch', fileId: 'f1' } }, 'unsupported-field'],
      [{ mutation: { type: 'add_fillet', selector: { kind: 'edge' } } }, 'unsupported-field'],
      [null, 'invalid-step'],
      [{}, 'invalid-mutation'],
      [{ mutation: null }, 'invalid-mutation'],
      [{ mutation: { type: '' } }, 'invalid-mutation'],
    ]
    for (const [step, code] of cases) {
      const classified = classifyLiveStep(step, 2)
      expect(classified.ok).toBe(false)
      if (!classified.ok) {
        expect(classified.code).toBe(code)
        expect(classified.message).toContain('step 2')
      }
    }
    expect(classifyLiveStep({ mutation: { type: 'add_sketch', featureId: 'sk1' } }, 0)).toMatchObject({
      ok: true,
      mutation: { type: 'add_sketch' },
      continueOnError: false,
    })
  })
})

describe('streamable HTTP MCP framing', () => {
  it('issues a session id, answers notifications 202, SSE when asked, and refuses bad sessions and Accept', async () => {
    const server = await startServer()
    const initialized = await initialize(server)
    const sessionId = initialized.sessionId

    const notification = await postMcp(server, { jsonrpc: '2.0', method: 'notifications/initialized' }, { sessionId })
    expect(notification.status).toBe(202)
    expect(notification.text).toBe('')

    const sse = await callTool(server, sessionId, 'live_tabs', {}, 'text/event-stream')
    expect(sse.payload).toEqual({ ok: true, tabs: [] })
    // The SSE text parse helper consumed the event; check a raw request too.
    const rawSse = await postMcp(
      server,
      rpcRequest(2, 'tools/call', { name: 'live_tabs', arguments: {} }),
      { sessionId, accept: 'text/event-stream' },
    )
    expect(rawSse.headers.get('content-type')).toContain('text/event-stream')
    expect(rawSse.text).toContain('event: message')
    expect(rawSse.text).toContain('data: ')

    const noSession = await postMcp(server, rpcRequest(3, 'tools/list', {}))
    expect(noSession.status).toBe(400)
    expect(noSession.rpc).toMatchObject({ jsonrpc: '2.0', error: { code: -32600 } })

    const badAccept = await postMcp(server, rpcRequest(4, 'tools/list', {}), { sessionId, accept: 'application/xml' })
    expect(badAccept.status).toBe(406)

    const getController = new AbortController()
    const stream = await fetch(server.mcpUrl, {
      method: 'GET',
      headers: { accept: 'text/event-stream', 'mcp-session-id': sessionId },
      signal: getController.signal,
    })
    expect(stream.status).toBe(200)
    expect(stream.headers.get('content-type')).toContain('text/event-stream')
    getController.abort()

    const getNoAccept = await fetch(server.mcpUrl, {
      method: 'GET',
      headers: { 'mcp-session-id': sessionId },
    })
    expect(getNoAccept.status).toBe(406)
    const getBadAccept = await fetch(server.mcpUrl, {
      method: 'GET',
      headers: { accept: 'application/xml', 'mcp-session-id': sessionId },
    })
    expect(getBadAccept.status).toBe(406)
    const getNoSession = await fetch(server.mcpUrl, {
      method: 'GET',
      headers: { accept: 'text/event-stream' },
    })
    expect(getNoSession.status).toBe(400)
    const deleteNoSession = await fetch(server.mcpUrl, { method: 'DELETE' })
    expect(deleteNoSession.status).toBe(400)

    const deleted = await fetch(server.mcpUrl, {
      method: 'DELETE',
      headers: { 'mcp-session-id': sessionId },
    })
    expect(deleted.status).toBe(204)
    const afterDelete = await postMcp(server, rpcRequest(5, 'tools/list', {}), { sessionId })
    expect(afterDelete.status).toBe(400)
    expect(afterDelete.rpc).toMatchObject({ error: { code: -32600 } })
  })

  it('applies the Origin allowlist to /mcp when a browser sends one', async () => {
    const server = await startServer()
    const refused = await postMcp(server, rpcRequest(1, 'initialize', {}), { origin: 'http://evil.example' })
    expect(refused.status).toBe(403)
    const allowed = await postMcp(server, rpcRequest(1, 'initialize', {}), { origin: 'http://localhost:5173' })
    expect(allowed.status).toBe(200)
  })
})

describe('single harness session lock', () => {
  it('refuses a live_run from another session naming the holder, and releases on DELETE', async () => {
    const server = await startServer()
    const first = await initialize(server)
    const second = await initialize(server)
    expect(second.sessionId).not.toBe(first.sessionId)

    // First live_run takes the lock even before a tab is connected; it fails on
    // the missing tab, but the session holds the lock.
    const firstRun = await callTool(server, first.sessionId, 'live_run', {
      tab: 'tab_missing',
      steps: [{ mutation: { type: 'add_sketch', featureId: 'sk1' } }],
      expectedDocHash: 'd',
    })
    expect(firstRun.isError).toBe(true)
    expect(String(firstRun.payload.error)).toContain('tab_missing')

    const secondRun = await callTool(server, second.sessionId, 'live_run', {
      tab: 'tab_missing',
      steps: [{ mutation: { type: 'add_sketch', featureId: 'sk1' } }],
      expectedDocHash: 'd',
    })
    expect(secondRun.isError).toBe(true)
    expect(String(secondRun.payload.error)).toContain('locked')
    expect(String(secondRun.payload.error)).toContain(first.sessionId)

    const readOnly = await callTool(server, second.sessionId, 'live_tabs', {})
    expect(readOnly.isError).toBe(false)
    expect(readOnly.payload.ok).toBe(true)

    const deleted = await fetch(server.mcpUrl, {
      method: 'DELETE',
      headers: { 'mcp-session-id': first.sessionId },
    })
    expect(deleted.status).toBe(204)

    const afterRelease = await callTool(server, second.sessionId, 'live_run', {
      tab: 'tab_missing',
      steps: [{ mutation: { type: 'add_sketch', featureId: 'sk1' } }],
      expectedDocHash: 'd',
    })
    expect(String(afterRelease.payload.error)).toContain('tab_missing')
    expect(String(afterRelease.payload.error)).not.toContain('locked')
  })

  it('releases the lock after the inactivity timeout', async () => {
    const server = await startServer({ lockTimeoutMs: 35 })
    const first = await initialize(server)
    const second = await initialize(server)
    await callTool(server, first.sessionId, 'live_run', {
      tab: 'tab_missing',
      steps: [{ mutation: { type: 'add_sketch', featureId: 'sk1' } }],
      expectedDocHash: 'd',
    })
    await new Promise(resolve => setTimeout(resolve, 80))
    const secondRun = await callTool(server, second.sessionId, 'live_run', {
      tab: 'tab_missing',
      steps: [{ mutation: { type: 'add_sketch', featureId: 'sk1' } }],
      expectedDocHash: 'd',
    })
    expect(String(secondRun.payload.error)).toContain('tab_missing')
    expect(String(secondRun.payload.error)).not.toContain('locked')
  })

  it('does not acquire the lock or dispatch tools for a notification', async () => {
    const server = await startServer()
    const first = await initialize(server)
    const second = await initialize(server)
    const step = { mutation: { type: 'add_sketch', featureId: 'sk1' } }
    const notification = await postMcp(server, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        name: 'live_run',
        arguments: { tab: 'tab_missing', steps: [step], expectedDocHash: 'd' },
      },
    }, { sessionId: first.sessionId })
    expect(notification.status).toBe(202)
    expect(notification.text).toBe('')
    const secondRun = await callTool(server, second.sessionId, 'live_run', {
      tab: 'tab_missing',
      steps: [step],
      expectedDocHash: 'd',
    })
    expect(String(secondRun.payload.error)).toContain('tab_missing')
    expect(String(secondRun.payload.error)).not.toContain('locked')
  })

  it('serializes concurrent live_run calls from the holder', async () => {
    const server = await startServer({ lockTimeoutMs: 1000, heartbeatIntervalMs: 5000 })
    const tab = new AutoTab(server, { guardDelayMs: 40, changeHashes: false })
    const tabId = await tab.connect()
    try {
      const { sessionId } = await initialize(server)
      const step = { mutation: { type: 'add_sketch', featureId: 'sk1' } }
      const firstPromise = callTool(server, sessionId, 'live_run', {
        tab: tabId,
        steps: [step],
        expectedAuthoredHash: 'authored-hash-0',
      })
      await waitUntil(() => tab.guardRequested >= 1)
      const secondPromise = callTool(server, sessionId, 'live_run', {
        tab: tabId,
        steps: [step],
        expectedAuthoredHash: 'authored-hash-0',
      })
      const [first, second] = await Promise.all([firstPromise, secondPromise])
      expect(first.payload.ok).toBe(true)
      expect(second.payload.ok).toBe(true)
      expect(tab.guardRequested).toBe(2)
      expect(tab.maxGuardActive).toBe(1)
    } finally {
      tab.close()
    }
  })

  it('keeps the running lock when a queued tab disconnects', async () => {
    const server = await startServer({ lockTimeoutMs: 1000, heartbeatIntervalMs: 5000 })
    const tabA = new AutoTab(server, { guardDelayMs: 200, changeHashes: false })
    const tabB = new AutoTab(server, { docId: 'doc-2', changeHashes: false })
    const tabAId = await tabA.connect()
    const tabBId = await tabB.connect()
    try {
      const { sessionId } = await initialize(server)
      const other = await initialize(server)
      const step = { mutation: { type: 'add_sketch', featureId: 'sk1' } }
      const runA = callTool(server, sessionId, 'live_run', {
        tab: tabAId,
        steps: [step],
        expectedAuthoredHash: 'authored-hash-0',
      })
      await waitUntil(() => tabA.guardRequested >= 1)
      const runB = callTool(server, sessionId, 'live_run', {
        tab: tabBId,
        steps: [step],
        expectedAuthoredHash: 'authored-hash-0',
      })
      await new Promise(resolve => setTimeout(resolve, 20))
      tabB.close()
      const resultB = await runB
      expect(resultB.isError).toBe(true)
      expect(String(resultB.payload.error)).toContain(tabBId)
      const during = await callTool(server, other.sessionId, 'live_run', {
        tab: 'tab_missing',
        steps: [step],
        expectedDocHash: 'd',
      })
      expect(String(during.payload.error)).toContain('locked')
      expect(String(during.payload.error)).toContain(sessionId)
      const resultA = await runA
      expect(resultA.payload.ok).toBe(true)
    } finally {
      tabA.close()
      tabB.close()
    }
  })

  it('does not expire the lock while a run is actively executing', async () => {
    const server = await startServer({ lockTimeoutMs: 40, heartbeatIntervalMs: 5000 })
    const tab = new AutoTab(server, { guardDelayMs: 120 })
    const tabId = await tab.connect()
    try {
      const first = await initialize(server)
      const second = await initialize(server)
      const step = { mutation: { type: 'add_sketch', featureId: 'sk1' } }
      const runA = callTool(server, first.sessionId, 'live_run', {
        tab: tabId,
        steps: [step],
        expectedAuthoredHash: 'authored-hash-0',
      })
      await waitUntil(() => tab.guardRequested >= 1)
      await new Promise(resolve => setTimeout(resolve, 70))
      const during = await callTool(server, second.sessionId, 'live_run', {
        tab: 'tab_missing',
        steps: [step],
        expectedDocHash: 'd',
      })
      expect(String(during.payload.error)).toContain('locked')
      expect(String(during.payload.error)).toContain(first.sessionId)
      const resultA = await runA
      expect(resultA.payload.ok).toBe(true)
      await new Promise(resolve => setTimeout(resolve, 80))
      const after = await callTool(server, second.sessionId, 'live_run', {
        tab: 'tab_missing',
        steps: [step],
        expectedDocHash: 'd',
      })
      expect(String(after.payload.error)).toContain('tab_missing')
      expect(String(after.payload.error)).not.toContain('locked')
    } finally {
      tab.close()
    }
  })

  it('waits for an in-flight run before DELETE releases the lock', async () => {
    const server = await startServer({ lockTimeoutMs: 1000, heartbeatIntervalMs: 5000 })
    const tab = new AutoTab(server, { guardDelayMs: 100 })
    const tabId = await tab.connect()
    try {
      const first = await initialize(server)
      const second = await initialize(server)
      const step = { mutation: { type: 'add_sketch', featureId: 'sk1' } }
      const runA = callTool(server, first.sessionId, 'live_run', {
        tab: tabId,
        steps: [step],
        expectedAuthoredHash: 'authored-hash-0',
      })
      await waitUntil(() => tab.guardRequested >= 1)
      const deletePromise = fetch(server.mcpUrl, {
        method: 'DELETE',
        headers: { 'mcp-session-id': first.sessionId },
      })
      await new Promise(resolve => setTimeout(resolve, 20))
      const during = await callTool(server, second.sessionId, 'live_run', {
        tab: 'tab_missing',
        steps: [step],
        expectedDocHash: 'd',
      })
      expect(String(during.payload.error)).toContain('locked')
      expect(String(during.payload.error)).toContain(first.sessionId)
      const [deleted, resultA] = await Promise.all([deletePromise, runA])
      expect(deleted.status).toBe(204)
      expect(resultA.payload.ok).toBe(true)
      const after = await callTool(server, second.sessionId, 'live_run', {
        tab: 'tab_missing',
        steps: [step],
        expectedDocHash: 'd',
      })
      expect(String(after.payload.error)).toContain('tab_missing')
      expect(String(after.payload.error)).not.toContain('locked')
    } finally {
      tab.close()
    }
  })

  it('aborts a mid-run tab disconnect with its applied prefix and releases the lock', async () => {
    const server = await startServer({ lockTimeoutMs: 1000, heartbeatIntervalMs: 5000 })
    const tab = new AutoTab(server, {
      onGuard: index => index === 2 ? 'close' : 'reply',
    })
    const tabId = await tab.connect()
    try {
      const first = await initialize(server)
      const second = await initialize(server)
      const steps = [
        { mutation: { type: 'add_sketch', featureId: 'sk1' } },
        { mutation: { type: 'add_sketch', featureId: 'sk2' } },
      ]
      const result = await callTool(server, first.sessionId, 'live_run', {
        tab: tabId,
        steps,
        expectedAuthoredHash: 'authored-hash-0',
      })
      expect(result.isError).toBe(true)
      expect(result.payload.ok).toBe(false)
      expect(String(result.payload.error)).toMatch(/disconnected|failed mid-run/)
      const outcomes = result.payload.steps as Array<{ ok: boolean }>
      expect(outcomes).toHaveLength(1)
      expect(outcomes[0].ok).toBe(true)
      expect(result.payload.docHash).toBe('doc-hash-1')
      expect(result.payload.authoredHash).toBe('authored-hash-1')
      expect(result.payload.undoEntries).toBe(1)
      await new Promise(resolve => setTimeout(resolve, 20))
      const after = await callTool(server, second.sessionId, 'live_run', {
        tab: 'tab_missing',
        steps: [steps[0]],
        expectedDocHash: 'd',
      })
      expect(String(after.payload.error)).toContain('tab_missing')
      expect(String(after.payload.error)).not.toContain('locked')
    } finally {
      tab.close()
    }
  })
})

describe('WebSocket tab link', () => {
  it('refuses a wrong token, registers distinct ids for correct tokens, and removes a closed tab', async () => {
    // This case tests registration and removal, not heartbeat timing; keep the
    // heartbeat out of the window so a loaded suite cannot drop the tab first.
    const server = await startServer({ heartbeatIntervalMs: 5000 })
    const { sessionId } = await initialize(server)

    const bad = connectTab(server, { token: 'wrong', origin: 'http://localhost:5173' })
    const badClose = await bad.closed
    expect(badClose.code).toBe(1008)
    await new Promise(resolve => setTimeout(resolve, 20))
    const afterBad = await callTool(server, sessionId, 'live_tabs', {})
    expect(afterBad.payload.tabs).toEqual([])

    const one = connectTab(server, { origin: 'http://localhost:5173' })
    const registeredOne = await one.waitFor(frame => frame.kind === 'registered')
    expect(String(registeredOne.tabId)).toMatch(/^tab_1_/)
    const two = connectTab(server, { origin: 'http://127.0.0.1:5173' })
    const registeredTwo = await two.waitFor(frame => frame.kind === 'registered')
    expect(String(registeredTwo.tabId)).toMatch(/^tab_2_/)
    expect(registeredOne.tabId).not.toBe(registeredTwo.tabId)

    const listed = await callTool(server, sessionId, 'live_tabs', {})
    expect((listed.payload.tabs as Array<{ id: string }>).map(row => row.id)).toEqual([
      registeredOne.tabId,
      registeredTwo.tabId,
    ])

    one.ws.close()
    await one.closed
    await new Promise(resolve => setTimeout(resolve, 20))
    const remaining = await callTool(server, sessionId, 'live_tabs', {})
    expect((remaining.payload.tabs as Array<{ id: string }>).map(row => row.id)).toEqual([registeredTwo.tabId])
    two.ws.close()
    await two.closed
  })

  it('refuses a missing or foreign Origin on /ws', async () => {
    const server = await startServer()
    const missing = connectTab(server, { origin: undefined, sendAuth: false })
    const missingClose = await missing.closed
    expect(missingClose.code).not.toBe(1000)
    const foreign = connectTab(server, { origin: 'http://evil.example', sendAuth: false })
    const foreignClose = await foreign.closed
    expect(foreignClose.code).not.toBe(1000)
  })

  it('closes a socket whose auth frame never arrives', async () => {
    const server = await startServer({ authTimeoutMs: 30 })
    const silent = connectTab(server, { origin: 'http://localhost:5173', sendAuth: false })
    await waitForOpen(silent.ws)
    const closed = await Promise.race([
      silent.closed,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('auth timeout did not close the socket')), 500)),
    ])
    expect(closed.code).toBe(1008)
  })

  it('drops a tab after missed heartbeats', async () => {
    const server = await startServer({ heartbeatIntervalMs: 15, heartbeatMisses: 2 })
    const { sessionId } = await initialize(server)
    const tab = connectTab(server, { origin: 'http://localhost:5173' })
    const registered = await tab.waitFor(frame => frame.kind === 'registered')
    expect(typeof registered.tabId).toBe('string')
    await new Promise(resolve => setTimeout(resolve, 70))
    const listed = await callTool(server, sessionId, 'live_tabs', {})
    expect(listed.payload.tabs).toEqual([])
  })
})
