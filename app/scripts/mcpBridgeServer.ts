// The live MCP bridge server: a loopback streamable-HTTP MCP endpoint at /mcp
// for the harness and a WebSocket endpoint at /ws for browser tabs, on one
// fixed port. The protocol handler is the shared createMcpServer instance
// configured with the live tool table; the WebSocket tab transport comes from
// scripts/tabRegistry.ts. The entry scripts/mcpBridge.ts only parses the
// environment, generates the token and prints the connection string.

import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createLiveMcpServer } from '@/drive/liveMcpServer'
import { createLiveOps } from '@/drive/liveOps'
import { createTabRegistry, ALLOWED_DEV_ORIGINS } from './tabRegistry'

export interface BridgeServerOptions {
  token: string
  port?: number
  host?: string
  lockTimeoutMs?: number
  heartbeatIntervalMs?: number
  heartbeatMisses?: number
  authTimeoutMs?: number
  requestTimeoutMs?: number
  tabsTimeoutMs?: number
}

export interface BridgeServer {
  port: number
  host: string
  mcpUrl: string
  connectionString: string
  close(): Promise<void>
}

interface BridgeSession {
  id: string
  streams: Map<ServerResponse, ReturnType<typeof setInterval>>
}

interface RunLock {
  holder: string
  timer: ReturnType<typeof setTimeout> | null
  queue: Promise<void>
  runTab: string | null
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function headerValue(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name.toLowerCase()]
  if (typeof value === 'string') return value
  if (Array.isArray(value) && value.length > 0) return value[0]
  return null
}

function originAllowed(origin: string | null): boolean {
  return origin === null || ALLOWED_DEV_ORIGINS.has(origin)
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => {
      text += chunk
      if (text.length > 8_000_000) {
        reject(new Error('request body too large'))
        req.destroy()
      }
    })
    req.on('end', () => resolve(text))
    req.on('error', reject)
  })
}

function jsonRpcError(id: unknown, code: number, message: string): unknown {
  const rpcId = typeof id === 'string' || typeof id === 'number' || id === null ? id : null
  return { jsonrpc: '2.0', id: rpcId, error: { code, message } }
}

function acceptsPost(req: IncomingMessage): { ok: true; sse: boolean } | { ok: false } {
  const accept = headerValue(req, 'accept')
  if (accept === null) return { ok: false }
  const lower = accept.toLowerCase()
  const json = lower.includes('application/json')
  const sse = lower.includes('text/event-stream')
  if (!json && !sse) return { ok: false }
  return { ok: true, sse }
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  if (res.writableEnded) return
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

function sendRpc(
  res: ServerResponse,
  response: unknown,
  sse: boolean,
  headers: Record<string, string> = {},
): void {
  if (sse) {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      ...headers,
    })
    res.end(`event: message\ndata: ${JSON.stringify(response)}\n\n`)
    return
  }
  sendJson(res, 200, response, headers)
}

export async function startBridgeServer(options: BridgeServerOptions): Promise<BridgeServer> {
  const host = options.host ?? '127.0.0.1'
  const lockTimeoutMs = options.lockTimeoutMs ?? 60_000
  const sessions = new Map<string, BridgeSession>()
  let lock: RunLock | null = null

  const releaseLock = (): void => {
    if (lock !== null && lock.timer !== null) clearTimeout(lock.timer)
    lock = null
  }

  const armLockTimer = (current: RunLock): void => {
    if (current.timer !== null) clearTimeout(current.timer)
    current.timer = setTimeout(() => {
      if (lock === current) releaseLock()
    }, lockTimeoutMs)
    current.timer.unref?.()
  }

  const touchLock = (sessionId: string): void => {
    if (lock !== null && lock.holder === sessionId) armLockTimer(lock)
  }

  const registry = createTabRegistry({
    token: options.token,
    ...(options.heartbeatIntervalMs !== undefined && { heartbeatIntervalMs: options.heartbeatIntervalMs }),
    ...(options.heartbeatMisses !== undefined && { heartbeatMisses: options.heartbeatMisses }),
    ...(options.authTimeoutMs !== undefined && { authTimeoutMs: options.authTimeoutMs }),
    ...(options.requestTimeoutMs !== undefined && { requestTimeoutMs: options.requestTimeoutMs }),
    onTabDisconnect: tabId => {
      if (lock !== null && lock.runTab === tabId) releaseLock()
    },
  })
  const liveOps = createLiveOps(registry.transport, {
    ...(options.tabsTimeoutMs !== undefined && { tabsTimeoutMs: options.tabsTimeoutMs }),
    ...(options.requestTimeoutMs !== undefined && { requestTimeoutMs: options.requestTimeoutMs }),
  })
  const mcpServer = createLiveMcpServer(liveOps)

  const lockRefusal = (message: Record<string, unknown>, tab: string | null): unknown => {
    const holder = lock?.holder ?? 'unknown'
    const error = `live_run is locked by harness session ${holder}; only one session may drive the live bridge at a time`
    registry.transport.emitActivity(tab, { kind: 'refused', tool: 'live_run', tab, error })
    const id = message.id ?? null
    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error }) }],
        isError: true,
      },
    }
  }

  const handlePost = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const accepted = acceptsPost(req)
    if (!accepted.ok) {
      sendJson(res, 406, { error: 'Accept must include application/json or text/event-stream' })
      return
    }
    let text: string
    try {
      text = await readBody(req)
    } catch (e) {
      sendJson(res, 400, jsonRpcError(null, -32700, e instanceof Error ? e.message : String(e)))
      return
    }
    let message: unknown
    try {
      message = JSON.parse(text)
    } catch {
      sendJson(res, 400, jsonRpcError(null, -32700, 'parse error'))
      return
    }
    const record = isObject(message) ? message : {}
    const isInitialize = record.method === 'initialize'
    if (isInitialize) {
      const sessionId = randomBytes(18).toString('base64url')
      sessions.set(sessionId, { id: sessionId, streams: new Map() })
      const response = await mcpServer.handle(message)
      if (response === null) {
        res.writeHead(202, { 'Mcp-Session-Id': sessionId })
        res.end()
        return
      }
      sendRpc(res, response, accepted.sse, { 'Mcp-Session-Id': sessionId })
      return
    }
    const sessionId = headerValue(req, 'mcp-session-id')
    const session = sessionId === null ? undefined : sessions.get(sessionId)
    if (sessionId === null || session === undefined) {
      sendJson(
        res,
        400,
        jsonRpcError(isObject(message) ? message.id : null, -32600, 'invalid or missing Mcp-Session-Id'),
      )
      return
    }
    touchLock(sessionId)
    const params = isObject(record.params) ? record.params : {}
    const isLiveRun = record.method === 'tools/call' && params.name === 'live_run'
    if (isLiveRun) {
      if (lock !== null && lock.holder !== sessionId) {
        const args = isObject(params.arguments) ? params.arguments : {}
        const tab = typeof args.tab === 'string' ? args.tab : null
        sendRpc(res, lockRefusal(record, tab), accepted.sse)
        return
      }
      if (lock === null) {
        lock = { holder: sessionId, timer: null, queue: Promise.resolve(), runTab: null }
        armLockTimer(lock)
      }
      const current = lock
      const previous = current.queue
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      current.queue = previous.then(() => gate)
      const args = isObject(params.arguments) ? params.arguments : {}
      if (typeof args.tab === 'string') current.runTab = args.tab
      await previous
      let response: unknown
      try {
        response = await mcpServer.handle(message)
      } finally {
        release()
        if (lock === current && current.runTab === (typeof args.tab === 'string' ? args.tab : null)) {
          current.runTab = null
        }
        touchLock(sessionId)
      }
      if (response === null) {
        res.writeHead(202)
        res.end()
        return
      }
      sendRpc(res, response, accepted.sse)
      return
    }
    const response = await mcpServer.handle(message)
    touchLock(sessionId)
    if (response === null) {
      res.writeHead(202)
      res.end()
      return
    }
    sendRpc(res, response, accepted.sse)
  }

  const handleGet = (req: IncomingMessage, res: ServerResponse): void => {
    const sessionId = headerValue(req, 'mcp-session-id')
    const session = sessionId === null ? undefined : sessions.get(sessionId)
    if (sessionId === null || session === undefined) {
      sendJson(res, 400, jsonRpcError(null, -32600, 'invalid or missing Mcp-Session-Id'))
      return
    }
    touchLock(sessionId)
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    })
    res.flushHeaders?.()
    res.write(': connected\n\n')
    // Last-Event-ID resumption is unsupported in phase 1 and ignored.
    const timer = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n')
    }, 15_000)
    timer.unref?.()
    session.streams.set(res, timer)
    req.on('close', () => {
      const stored = session.streams.get(res)
      if (stored !== undefined) clearInterval(stored)
      session.streams.delete(res)
    })
  }

  const handleDelete = (req: IncomingMessage, res: ServerResponse): void => {
    const sessionId = headerValue(req, 'mcp-session-id')
    const session = sessionId === null ? undefined : sessions.get(sessionId)
    if (sessionId === null || session === undefined) {
      sendJson(res, 400, jsonRpcError(null, -32600, 'invalid or missing Mcp-Session-Id'))
      return
    }
    if (lock !== null && lock.holder === sessionId) releaseLock()
    for (const [stream, timer] of session.streams) {
      clearInterval(timer)
      if (!stream.writableEnded) stream.end()
    }
    session.streams.clear()
    sessions.delete(sessionId)
    res.writeHead(204)
    res.end()
  }

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', `http://${host}`)
    if (url.pathname !== '/mcp') {
      sendJson(res, 404, { error: 'not found' })
      return
    }
    if (!originAllowed(headerValue(req, 'origin'))) {
      sendJson(res, 403, { error: 'origin is not a loopback dev origin' })
      return
    }
    if (req.method === 'POST') {
      await handlePost(req, res)
      return
    }
    if (req.method === 'GET') {
      handleGet(req, res)
      return
    }
    if (req.method === 'DELETE') {
      handleDelete(req, res)
      return
    }
    res.writeHead(405, { allow: 'GET, POST, DELETE' })
    res.end()
  }

  const httpServer = createServer((req, res) => {
    void handleRequest(req, res).catch(e => {
      if (!res.headersSent) {
        sendJson(res, 500, jsonRpcError(null, -32603, e instanceof Error ? e.message : String(e)))
      } else if (!res.writableEnded) {
        res.end()
      }
    })
  })
  httpServer.on('upgrade', (req, socket, head) => {
    registry.handleUpgrade(req, socket, head)
  })

  const requestedPort = options.port ?? 5123
  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        httpServer.off('listening', onListening)
        reject(error)
      }
      const onListening = (): void => {
        httpServer.off('error', onError)
        resolve()
      }
      httpServer.once('error', onError)
      httpServer.once('listening', onListening)
      httpServer.listen(requestedPort, host)
    })
  } catch (e) {
    void registry.close().catch(() => undefined)
    throw e
  }

  const address = httpServer.address() as AddressInfo | null
  const port = address !== null ? address.port : requestedPort
  const connectionHost = host === 'localhost' ? 'localhost' : '127.0.0.1'
  const mcpUrl = `http://${connectionHost}:${port}/mcp`
  const connectionString = `oversolved-agent://${connectionHost}:${port}?token=${options.token}`

  return {
    port,
    host: connectionHost,
    mcpUrl,
    connectionString,
    async close() {
      releaseLock()
      for (const session of sessions.values()) {
        for (const [stream, timer] of session.streams) {
          clearInterval(timer)
          if (!stream.writableEnded) stream.end()
        }
        session.streams.clear()
      }
      sessions.clear()
      await registry.close()
      await new Promise<void>(resolve => {
        if (!httpServer.listening) {
          resolve()
          return
        }
        httpServer.close(() => resolve())
        httpServer.closeAllConnections?.()
      })
    },
  }
}
