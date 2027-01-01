// The Node-only WebSocket registry behind the live MCP bridge. It owns the
// browser tab sockets, the auth-frame token check, heartbeat liveness and the
// request/reply frame bridge the pure liveOps module calls. It is kept out of
// src/drive/ because that folder is imported by the browser build and must
// never import ws or node:http.

import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, WebSocket } from 'ws'
import type { LiveCallContext, LiveRequestResult, LiveTabConnection, LiveTabMethod, LiveTabTransport } from '@/drive/liveOps'

export const ALLOWED_DEV_ORIGINS: ReadonlySet<string> = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
])

export interface TabRegistryOptions {
  token: string
  heartbeatIntervalMs?: number
  heartbeatMisses?: number
  authTimeoutMs?: number
  requestTimeoutMs?: number
  onTabDisconnect?: (tabId: string) => void
}

export interface TabRegistry {
  transport: LiveTabTransport
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void
  close(): Promise<void>
}

interface PendingRequest {
  resolve: (result: LiveRequestResult) => void
  timer: ReturnType<typeof setTimeout>
}

interface TabState {
  id: string
  url: string
  connectedAt: number
  lastSeen: number
  socket: WebSocket
  pending: Map<string, PendingRequest>
  nextRequestId: number
  stale: boolean
  lastFailure: string | null
}

function tokenMatches(expected: string, actual: unknown): boolean {
  if (typeof actual !== 'string') return false
  const left = Buffer.from(expected, 'utf8')
  const right = Buffer.from(actual, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  try {
    socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  } catch {
    // The peer may already be gone.
  }
  socket.destroy()
}

export function createTabRegistry(options: TabRegistryOptions): TabRegistry {
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 5000
  const heartbeatMisses = options.heartbeatMisses ?? 3
  const authTimeoutMs = options.authTimeoutMs ?? 5000
  const defaultRequestTimeoutMs = options.requestTimeoutMs ?? 30_000
  const wss = new WebSocketServer({ noServer: true })
  const tabs = new Map<string, TabState>()
  let tabCounter = 0

  const sendFrame = (socket: WebSocket, frame: unknown): void => {
    if (socket.readyState !== WebSocket.OPEN) return
    try {
      socket.send(JSON.stringify(frame))
    } catch {
      // A failed send is followed by close; the caller handles the close.
    }
  }

  const removeTab = (tab: TabState): void => {
    if (tabs.get(tab.id) !== tab) return
    tabs.delete(tab.id)
    for (const pending of tab.pending.values()) {
      clearTimeout(pending.timer)
      pending.resolve({ ok: false, error: `tab "${tab.id}" disconnected` })
    }
    tab.pending.clear()
    options.onTabDisconnect?.(tab.id)
  }

  const handleMessage = (socket: WebSocket, raw: string): void => {
    let frame: unknown
    try {
      frame = JSON.parse(raw)
    } catch {
      return
    }
    if (!isObject(frame)) return
    const existing = [...tabs.values()].find(tab => tab.socket === socket)
    if (existing === undefined) {
      if (frame.kind !== 'auth') return
      if (!tokenMatches(options.token, frame.token)) {
        socket.close(1008, 'authentication refused')
        return
      }
      clearTimeout((socket as WebSocket & { authTimer?: ReturnType<typeof setTimeout> }).authTimer)
      const id = `tab_${++tabCounter}_${randomBytes(3).toString('hex')}`
      const now = Date.now()
      const tab: TabState = {
        id,
        url: typeof frame.url === 'string' ? frame.url : '',
        connectedAt: now,
        lastSeen: now,
        socket,
        pending: new Map(),
        nextRequestId: 0,
        stale: false,
        lastFailure: null,
      }
      tabs.set(id, tab)
      socket.on('close', () => {
        removeTab(tab)
      })
      sendFrame(socket, { kind: 'registered', tabId: id })
      return
    }
    existing.lastSeen = Date.now()
    if (frame.kind === 'heartbeat') return
    if (frame.kind === 'reply') {
      const key = String(frame.id ?? '')
      const pending = existing.pending.get(key)
      if (pending === undefined) return
      clearTimeout(pending.timer)
      existing.pending.delete(key)
      existing.stale = false
      existing.lastFailure = null
      if (frame.ok === true) {
        pending.resolve({ ok: true, result: frame.result })
      } else {
        pending.resolve({
          ok: false,
          error: typeof frame.error === 'string' ? frame.error : 'tab request failed',
        })
      }
    }
  }

  wss.on('connection', socket => {
    const state = socket as WebSocket & { authTimer?: ReturnType<typeof setTimeout> }
    state.authTimer = setTimeout(() => {
      if ([...tabs.values()].some(tab => tab.socket === socket)) return
      socket.close(1008, 'authentication timeout')
    }, authTimeoutMs)
    socket.on('message', data => {
      handleMessage(socket, typeof data === 'string' ? data : data.toString())
    })
    socket.on('close', () => {
      clearTimeout(state.authTimer)
      const tab = [...tabs.values()].find(entry => entry.socket === socket)
      if (tab !== undefined) removeTab(tab)
    })
    socket.on('error', () => {
      // 'close' follows; removing there is the one path.
    })
  })

  const heartbeatSweep = setInterval(() => {
    const now = Date.now()
    for (const tab of [...tabs.values()]) {
      if (now - tab.lastSeen <= heartbeatIntervalMs * heartbeatMisses) continue
      removeTab(tab)
      tab.socket.close(1001, 'heartbeat timeout')
    }
  }, heartbeatIntervalMs)
  heartbeatSweep.unref?.()

  const transport: LiveTabTransport = {
    connectedTabs(): LiveTabConnection[] {
      return [...tabs.values()].map(tab => ({
        id: tab.id,
        url: tab.url,
        connectedAt: tab.connectedAt,
        lastSeen: tab.lastSeen,
        stale: tab.stale,
        lastFailure: tab.lastFailure,
      }))
    },
    request(
      tabId: string,
      method: LiveTabMethod,
      args: unknown,
      timeoutMs = defaultRequestTimeoutMs,
      context?: LiveCallContext,
    ) {
      const tab = tabs.get(tabId)
      if (tab === undefined || tab.socket.readyState !== WebSocket.OPEN) {
        return Promise.resolve({ ok: false, error: `tab "${tabId}" is not connected` })
      }
      const id = `req_${++tab.nextRequestId}`
      return new Promise<LiveRequestResult>(resolve => {
        const timer = setTimeout(() => {
          tab.pending.delete(id)
          const error = `tab "${tabId}" did not answer within ${timeoutMs} ms`
          tab.stale = true
          tab.lastFailure = error
          resolve({ ok: false, error })
        }, timeoutMs)
        tab.pending.set(id, { resolve, timer })
        try {
          tab.socket.send(JSON.stringify({
            kind: 'request',
            id,
            method,
            args,
            ...(context !== undefined && { call: context }),
          }))
        } catch (e) {
          clearTimeout(timer)
          tab.pending.delete(id)
          const error = e instanceof Error ? e.message : String(e)
          tab.stale = true
          tab.lastFailure = error
          resolve({ ok: false, error })
        }
      })
    },
    emitActivity(tabId: string | null, payload: Record<string, unknown>): void {
      const frame = { kind: 'event', name: 'activity', payload }
      if (tabId === null) {
        for (const tab of tabs.values()) sendFrame(tab.socket, frame)
        return
      }
      const tab = tabs.get(tabId)
      if (tab !== undefined) sendFrame(tab.socket, frame)
    },
  }

  return {
    transport,
    handleUpgrade(req, socket, head) {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname !== '/ws') {
        rejectUpgrade(socket, 404, 'Not Found')
        return
      }
      const origin = req.headers.origin
      if (typeof origin !== 'string' || !ALLOWED_DEV_ORIGINS.has(origin)) {
        rejectUpgrade(socket, 403, 'Forbidden')
        return
      }
      wss.handleUpgrade(req, socket, head, ws => {
        wss.emit('connection', ws, req)
      })
    },
    close() {
      clearInterval(heartbeatSweep)
      for (const tab of [...tabs.values()]) {
        removeTab(tab)
        try {
          tab.socket.terminate()
        } catch {
          // Already gone.
        }
      }
      wss.clients.forEach(client => {
        try {
          client.terminate()
        } catch {
          // Already gone.
        }
      })
      return new Promise<void>(resolve => {
        wss.close(() => resolve())
      })
    },
  }
}
