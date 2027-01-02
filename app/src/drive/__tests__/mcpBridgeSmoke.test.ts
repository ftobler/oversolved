// @vitest-environment node
//
// Integration smoke through the real bridge entry process and a raw-frame fake
// tab: spawn `scripts/mcpBridge.ts` on a free port, parse the printed
// connection string, authenticate a fake tab over WebSocket, and drive
// live_tabs, live_selection and live_run over the streamable HTTP MCP link.

import { spawn, type ChildProcessByStdio } from 'node:child_process'
import type { Readable } from 'node:stream'
import net from 'node:net'
import { once } from 'node:events'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { DRIVE_NODE_ARGS, FRONTEND_DIR } from './mcpStdioClient'
import { parseConnectionString } from '../bridgeClient'

let child: ChildProcessByStdio<null, Readable, Readable>
let mcpUrl = ''
let connectionString = ''
let wsUrl = ''
let token = ''

async function freePort(): Promise<number> {
  const server = net.createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  await new Promise<void>(resolve => server.close(() => resolve()))
  return port
}

function waitLines(proc: ChildProcessByStdio<null, Readable, Readable>, count: number): Promise<string[]> {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const lines: string[] = []
    const timer = setTimeout(() => reject(new Error(`bridge printed: ${buffer}`)), 10_000)
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk: string) => {
      buffer += chunk
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        lines.push(buffer.slice(0, newline).trim())
        buffer = buffer.slice(newline + 1)
        if (lines.length >= count) {
          clearTimeout(timer)
          resolve(lines)
          return
        }
        newline = buffer.indexOf('\n')
      }
    })
    proc.once('exit', code => {
      clearTimeout(timer)
      reject(new Error(`bridge exited early with code ${code}`))
    })
  })
}

interface FakeState {
  docId: string
  docHash: string
  authoredHash: string
  undo: string[]
  selection: string[]
}

class FakeTab {
  ws: WebSocket
  state: FakeState
  frames: Array<Record<string, unknown>> = []
  requests: Array<{ method: string; args: Record<string, unknown> }> = []

  constructor(state: FakeState) {
    this.state = state
    this.ws = new WebSocket(wsUrl, { headers: { origin: 'http://localhost:5173' } })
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
        featureCount: 1,
        rollback: null,
        editingFeatureId: null,
        history: { undo: [...this.state.undo], redo: [] },
        transactions: [],
        solve: { generation: 1, pending: false, running: false, lastError: null },
        validation: null,
        bodies: null,
      },
      editor: {
        normalSelection: [...this.state.selection],
        hoveredSelectionId: null,
        hoveredVertexId: null,
        activeTool: 'rect',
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

  handleRequest(frame: Record<string, unknown>): void {
    const id = frame.id
    const method = String(frame.method)
    const args = (typeof frame.args === 'object' && frame.args !== null ? frame.args : {}) as Record<string, unknown>
    this.requests.push({ method, args })
    const reply = (result: unknown): void => {
      this.ws.send(JSON.stringify({ kind: 'reply', id, ok: true, result }))
    }
    if (method === 'inspect') {
      reply(this.inspection())
      return
    }
    if (method === 'idle') {
      reply(null)
      return
    }
    if (method === 'commands') {
      reply([{ id: 'undo', label: 'Undo', shortcut: 'mod+z', undoable: true, enabled: true }])
      return
    }
    if (method === 'guardedStep') {
      const expectedDoc = args.expectedDocHash
      const expectedAuthored = args.expectedAuthoredHash
      if (
        (expectedDoc !== undefined && expectedDoc !== this.state.docHash)
        || (expectedAuthored !== undefined && expectedAuthored !== this.state.authoredHash)
      ) {
        reply({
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
      const count = this.state.undo.length
      this.state.docHash = `doc-hash-${count}`
      this.state.authoredHash = `authored-hash-${count}`
      reply({
        outcome: {
          index: 0,
          kind: 'mutation',
          id: type,
          ok: true,
          createdIds: [`created-${count}`],
        },
        afterDocHash: this.state.docHash,
        afterAuthoredHash: this.state.authoredHash,
        undoEntries: 1,
      })
      return
    }
    reply({ ok: false, error: `unsupported ${method}` })
  }

  async connect(): Promise<string> {
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve())
      this.ws.once('error', reject)
    })
    this.ws.send(JSON.stringify({
      kind: 'auth',
      token,
      url: 'http://localhost:5173/documents/doc-1',
    }))
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no registered frame')), 2000)
      const check = (): void => {
        const frame = this.frames.find(entry => entry.kind === 'registered')
        if (frame === undefined) return
        clearTimeout(timer)
        this.ws.off('message', check)
        resolve()
      }
      this.ws.on('message', check)
      check()
    })
    return String(this.frames.find(entry => entry.kind === 'registered')?.tabId)
  }

  close(): void {
    this.ws.close()
  }
}

let rpcId = 1

async function post(payload: unknown, sessionId?: string): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
  }
  if (sessionId !== undefined) headers['mcp-session-id'] = sessionId
  const res = await fetch(mcpUrl, { method: 'POST', headers, body: JSON.stringify(payload) })
  const text = await res.text()
  return { status: res.status, headers: Object.fromEntries(res.headers.entries()), text, rpc: text ? JSON.parse(text) as Record<string, unknown> : {} }
}

async function initialize(): Promise<string> {
  const response = await post({
    jsonrpc: '2.0',
    id: rpcId++,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } },
  })
  const headers = response.headers as Record<string, string>
  const sessionId = headers['mcp-session-id']
  expect(sessionId).toBeTruthy()
  return sessionId
}

async function callTool(
  sessionId: string,
  name: string,
  args: Record<string, unknown> = {},
  expectError = false,
): Promise<Record<string, unknown>> {
  const response = await post({
    jsonrpc: '2.0',
    id: rpcId++,
    method: 'tools/call',
    params: { name, arguments: args },
  }, sessionId)
  expect(response.status).toBe(200)
  const rpc = response.rpc as {
    result: { content: Array<{ text: string }>; isError?: boolean }
  }
  if (expectError) {
    expect(rpc.result.isError, rpc.result.content[0].text).toBe(true)
  } else {
    expect(rpc.result.isError, rpc.result.content[0].text).toBeUndefined()
  }
  return JSON.parse(rpc.result.content[0].text) as Record<string, unknown>
}

describe('mcpBridge entry smoke', () => {
  let sessionId = ''

  beforeAll(async () => {
    const port = await freePort()
    child = spawn('node', [...DRIVE_NODE_ARGS, 'scripts/mcpBridge.ts'], {
      cwd: FRONTEND_DIR,
      env: { ...process.env, OVERSOLVED_MCPBRIDGE_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const lines = await waitLines(child, 2)
    const mcpLine = lines.find(line => line.startsWith('mcp: '))
    const connectLine = lines.find(line => line.startsWith('connect: '))
    expect(mcpLine).toBeDefined()
    expect(connectLine).toBeDefined()
    mcpUrl = mcpLine!.slice('mcp: '.length)
    connectionString = connectLine!.slice('connect: '.length)
    const parsed = parseConnectionString(connectionString)
    token = parsed.token
    wsUrl = parsed.wsUrl
    sessionId = await initialize()
  }, 20_000)

  afterAll(async () => {
    if (child === undefined) return
    child.kill('SIGTERM')
    await Promise.race([
      once(child, 'exit'),
      new Promise<void>(resolve => setTimeout(() => {
        child.kill('SIGKILL')
        resolve()
      }, 1000)),
    ])
  })

  it('live_tabs is empty, a wrong token never appears, and a registered fake tab lists', async () => {
    const empty = await callTool(sessionId, 'live_tabs')
    expect(empty).toEqual({ ok: true, tabs: [] })

    const wrong = new WebSocket(wsUrl, { headers: { origin: 'http://localhost:5173' } })
    await once(wrong, 'open')
    wrong.send(JSON.stringify({ kind: 'auth', token: 'wrong-token', url: 'http://localhost:5173/' }))
    const [code] = await once(wrong, 'close') as [number]
    expect(code).toBe(1008)
    await new Promise(resolve => setTimeout(resolve, 30))
    const stillEmpty = await callTool(sessionId, 'live_tabs')
    expect(stillEmpty.tabs).toEqual([])

    const tab = new FakeTab({
      docId: 'doc-1',
      docHash: 'doc-hash-0',
      authoredHash: 'authored-hash-0',
      undo: [],
      selection: ['entity:sk1:l1'],
    })
    const tabId = await tab.connect()
    try {
      const listed = await callTool(sessionId, 'live_tabs')
      const rows = listed.tabs as Array<Record<string, unknown>>
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        id: tabId,
        url: 'http://localhost:5173/documents/doc-1',
        docId: 'doc-1',
        editor: 'part',
        solve: { pending: false, running: false },
      })

      const selection = await callTool(sessionId, 'live_selection', { tab: tabId })
      expect(selection).toMatchObject({
        ok: true,
        tab: tabId,
        normalSelection: ['entity:sk1:l1'],
        activeTool: 'rect',
        docHash: 'doc-hash-0',
        authoredHash: 'authored-hash-0',
        belongsTo: null,
      })

      const ran = await callTool(sessionId, 'live_run', {
        tab: tabId,
        steps: [
          { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'One' } },
          { mutation: { type: 'rename_feature', featureId: 'sk1', label: 'Two' } },
        ],
        expectedAuthoredHash: 'authored-hash-0',
      })
      expect(ran).toMatchObject({
        ok: true,
        live: true,
        tab: tabId,
        docId: 'doc-1',
        docHash: 'doc-hash-2',
        authoredHash: 'authored-hash-2',
        undoEntries: 2,
      })
      expect(ran.steps as Array<{ ok: boolean }>).toHaveLength(2)
      expect((ran.steps as Array<{ ok: boolean }>).every(step => step.ok)).toBe(true)
      expect('features' in ran).toBe(false)

      const refused = await callTool(sessionId, 'live_run', {
        tab: tabId,
        steps: [{ command: 'undo' }],
        expectedAuthoredHash: 'authored-hash-2',
      }, true)
      expect(refused.ok).toBe(false)
      expect(String(refused.error)).toContain('step 0')
      expect(String(refused.error)).toContain('command')
      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 1000
        const check = (): void => {
          const event = tab.frames.find(frame =>
            frame.kind === 'event'
            && frame.name === 'activity'
            && (frame.payload as { kind?: string; tool?: string } | undefined)?.kind === 'refused'
            && (frame.payload as { tool?: string } | undefined)?.tool === 'live_run')
          if (event !== undefined) {
            resolve()
            return
          }
          if (Date.now() > deadline) {
            reject(new Error('no refusal event frame arrived'))
            return
          }
          setTimeout(check, 10)
        }
        check()
      })
    } finally {
      tab.close()
    }
  }, 20_000)
})
