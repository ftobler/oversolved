// The browser end of the live MCP bridge: pure transport, no React. The human
// pastes the connection string printed by `just mcpbridge`; this client opens
// the WebSocket, authenticates with the token in the first frame, sends a
// heartbeat, and maps the five accepted server methods onto the live
// window.__oversolved surface. It never sets selection, never clicks, and
// never reaches the mutation path except through the surface's guardedStep.

import type { DriveSurface } from '@/drive/driveSurface'
import type { ScriptStepOutcome } from '@/drive/scriptRunner'
import { classifyLiveStep } from '@/drive/liveSteps'
import { isJsonObject, type JsonObject } from '@/drive/jsonObject'

export type BridgeActivityKind = 'start' | 'complete' | 'refused' | 'error'

export interface BridgeActivity {
  kind: BridgeActivityKind
  tool: string
  tab: string | null
  steps?: number
  beforeHash?: string
  afterHash?: string
  undoEntries?: number
  error?: string
}

export interface ParsedConnectionString {
  host: string
  port: number
  token: string
  wsUrl: string
}

export interface BridgeSocket {
  readyState?: number
  send(data: string): void
  close(code?: number, reason?: string): void
  onopen?: ((event?: unknown) => void) | null
  onmessage?: ((event: { data: unknown }) => void) | null
  onclose?: ((event?: { code?: number; reason?: string }) => void) | null
  onerror?: ((event?: unknown) => void) | null
}

export type BridgeWebSocketCtor = new (url: string) => BridgeSocket

export interface BridgeClientOptions {
  WebSocket?: BridgeWebSocketCtor
  surface?: () => DriveSurface | undefined
  href?: () => string
  heartbeatMs?: number
  onActivity?: (activity: BridgeActivity) => void
  onClose?: (reason: string) => void
  setInterval?: typeof setInterval
  clearInterval?: typeof clearInterval
}

const ALLOWED_METHODS = new Set(['inspect', 'script', 'commands', 'idle', 'guardedStep'])
const TOOL_BY_METHOD: Record<string, string> = {
  inspect: 'live_inspect',
  commands: 'live_commands',
  guardedStep: 'live_run',
  idle: 'idle',
  script: 'live_run',
}
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost'])
const OPEN_STATE = 1

function defaultSurface(): DriveSurface | undefined {
  return (globalThis as { __oversolved?: DriveSurface }).__oversolved
}

function defaultHref(): string {
  const location = (globalThis as { location?: { href?: string } }).location
  return location?.href ?? ''
}

function defaultWebSocket(): BridgeWebSocketCtor {
  const ctor = (globalThis as { WebSocket?: BridgeWebSocketCtor }).WebSocket
  if (ctor === undefined) throw new Error('no WebSocket implementation available')
  return ctor
}

function parseBridgeActivity(raw: unknown): BridgeActivity | null {
  if (!isJsonObject(raw)) return null
  const kind = raw.kind
  if (kind !== 'start' && kind !== 'complete' && kind !== 'refused' && kind !== 'error') return null
  if (typeof raw.tool !== 'string') return null
  if (raw.tab !== null && raw.tab !== undefined && typeof raw.tab !== 'string') return null
  const activity: BridgeActivity = {
    kind,
    tool: raw.tool,
    tab: typeof raw.tab === 'string' ? raw.tab : null,
  }
  if (typeof raw.steps === 'number' && Number.isFinite(raw.steps)) activity.steps = raw.steps
  if (typeof raw.beforeHash === 'string') activity.beforeHash = raw.beforeHash
  if (typeof raw.afterHash === 'string') activity.afterHash = raw.afterHash
  if (typeof raw.undoEntries === 'number' && Number.isFinite(raw.undoEntries)) {
    activity.undoEntries = raw.undoEntries
  }
  if (typeof raw.error === 'string') activity.error = raw.error
  return activity
}

function parseAuthority(authority: string): { host: string; port: number } {
  const match = /^([^:@]+):(\d+)$/.exec(authority)
  if (match === null) {
    if (!authority.includes(':')) throw new Error('connection string is missing a port')
    throw new Error('connection string host and port are malformed')
  }
  const host = match[1].toLowerCase()
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error('connection string host must be loopback (127.0.0.1 or localhost)')
  }
  const port = Number(match[2])
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('connection string port must be an integer between 1 and 65535')
  }
  return { host, port }
}

/** Parse `oversolved-agent://<loopback host>:<port>?token=<token>` into the
 *  loopback WebSocket URL and the token. The token never enters the URL. */
export function parseConnectionString(input: string): ParsedConnectionString {
  const raw = input.trim()
  if (!raw.startsWith('oversolved-agent://')) {
    throw new Error('connection string must use the oversolved-agent:// scheme')
  }
  const rest = raw.slice('oversolved-agent://'.length)
  if (rest.length === 0) throw new Error('connection string is missing a host and port')
  const queryAt = rest.indexOf('?')
  const beforeQuery = queryAt >= 0 ? rest.slice(0, queryAt) : rest
  const query = queryAt >= 0 ? rest.slice(queryAt + 1) : ''
  if (beforeQuery.includes('/')) {
    throw new Error('connection string must not include a path')
  }
  if (beforeQuery.length === 0) throw new Error('connection string is missing a host and port')
  const { host, port } = parseAuthority(beforeQuery)
  const params = new URLSearchParams(query)
  const token = params.get('token')
  if (typeof token !== 'string' || token.length === 0) {
    throw new Error('connection string is missing its token')
  }
  return { host, port, token, wsUrl: `ws://${host}:${port}/ws` }
}

function inspectOf(surface: DriveSurface | undefined): unknown {
  if (surface === undefined) return undefined
  try {
    return surface.inspect()
  } catch {
    return undefined
  }
}

function hashOf(inspection: unknown): string | undefined {
  if (!isJsonObject(inspection)) return undefined
  const session = isJsonObject(inspection.session) ? inspection.session : undefined
  if (session === undefined) return undefined
  if (typeof session.authoredHash === 'string') return session.authoredHash
  if (typeof session.docHash === 'string') return session.docHash
  return undefined
}

function undoLengthOf(inspection: unknown): number | undefined {
  if (!isJsonObject(inspection)) return undefined
  const session = isJsonObject(inspection.session) ? inspection.session : undefined
  if (session === undefined) return undefined
  const history = isJsonObject(session.history) ? session.history : undefined
  if (history === undefined || !Array.isArray(history.undo)) return undefined
  return history.undo.length
}

function sessionHashOf(inspection: unknown, field: 'docHash' | 'authoredHash'): string | null {
  if (!isJsonObject(inspection)) return null
  const session = isJsonObject(inspection.session) ? inspection.session : undefined
  if (session === undefined) return null
  const value = session[field]
  return typeof value === 'string' ? value : null
}

function docIdOf(inspection: unknown): string | null {
  if (!isJsonObject(inspection)) return null
  const session = isJsonObject(inspection.session) ? inspection.session : undefined
  if (session === undefined) return null
  return typeof session.docId === 'string' ? session.docId : null
}

export class BridgeClient {
  private readonly options: BridgeClientOptions
  private socket: BridgeSocket | null = null
  private tabId: string | null = null
  private heartbeat: ReturnType<typeof setInterval> | null = null
  private connectReject: ((error: Error) => void) | null = null
  private registered = false
  private authToken: string | null = null

  constructor(options: BridgeClientOptions = {}) {
    this.options = options
  }

  get connectedTabId(): string | null {
    return this.tabId
  }

  connect(connectionString: string): Promise<{ tabId: string; docId: string | null }> {
    if (this.socket !== null) {
      return Promise.reject(new Error('bridge client is already connected'))
    }
    let parsed: ParsedConnectionString
    try {
      parsed = parseConnectionString(connectionString)
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)))
    }
    const wsUrl = parsed.wsUrl
    this.authToken = parsed.token
    parsed.token = ''
    let socket: BridgeSocket
    try {
      const Ctor = this.options.WebSocket ?? defaultWebSocketFor()
      socket = new Ctor(wsUrl)
    } catch (e) {
      this.authToken = null
      return Promise.reject(e instanceof Error ? e : new Error(String(e)))
    }
    this.socket = socket
    this.registered = false
    this.tabId = null
    const surface = this.options.surface ?? defaultSurface
    const href = this.options.href ?? defaultHref
    const setIntervalFn = this.options.setInterval ?? setInterval
    const clearIntervalFn = this.options.clearInterval ?? clearInterval

    return new Promise((resolve, reject) => {
      let settled = false
      this.connectReject = (error: Error) => {
        if (settled) return
        settled = true
        reject(error)
      }
      const resolveOnce = (value: { tabId: string; docId: string | null }) => {
        if (settled) return
        settled = true
        this.connectReject = null
        resolve(value)
      }
      socket.onopen = () => {
        const token = this.authToken
        this.authToken = null
        // The token leaves the client with this one frame; the heartbeat and
        // every later frame carry none.
        socket.send(JSON.stringify({ kind: 'auth', token, url: href() }))
      }
      socket.onmessage = event => {
        const raw = typeof event.data === 'string' ? event.data : String(event.data)
        let frame: unknown
        try {
          frame = JSON.parse(raw)
        } catch {
          return
        }
        if (!isJsonObject(frame)) return
        if (frame.kind === 'registered') {
          if (typeof frame.tabId !== 'string' || frame.tabId.length === 0) return
          this.tabId = frame.tabId
          this.registered = true
          const inspection = inspectOf(surface())
          const docId = docIdOf(inspection)
          this.heartbeat = setIntervalFn(() => {
            if (this.socket !== null && (socket.readyState === undefined || socket.readyState === OPEN_STATE)) {
              try {
                socket.send(JSON.stringify({ kind: 'heartbeat' }))
              } catch {
                // A closed socket is handled by onclose; a failed heartbeat
                // must not throw from the timer.
              }
            }
          }, this.options.heartbeatMs ?? 5000)
          resolveOnce({ tabId: frame.tabId, docId })
          return
        }
        if (frame.kind === 'request') {
          this.handleRequest(frame)
          return
        }
        if (frame.kind === 'event' && frame.name === 'activity') {
          const activity = parseBridgeActivity(frame.payload)
          if (activity !== null) this.emitActivity(activity)
        }
      }
      socket.onerror = () => {
        if (!this.registered && this.connectReject !== null) {
          this.connectReject(new Error('bridge connection error'))
        }
      }
      socket.onclose = event => {
        this.stopHeartbeat(clearIntervalFn)
        this.authToken = null
        this.socket = null
        const wasRegistered = this.registered
        this.registered = false
        this.tabId = null
        if (!wasRegistered && this.connectReject !== null) {
          const code = typeof event?.code === 'number' ? ` (code ${event.code})` : ''
          this.connectReject(new Error(`bridge connection closed before registration${code}`))
        } else if (wasRegistered) {
          const code = typeof event?.code === 'number' ? ` (code ${event.code})` : ''
          this.options.onClose?.(`bridge connection closed${code}`)
        }
      }
    })
  }

  disconnect(): void {
    this.stopHeartbeat(this.options.clearInterval ?? clearInterval)
    this.authToken = null
    const socket = this.socket
    this.socket = null
    this.registered = false
    this.tabId = null
    if (this.connectReject !== null) {
      this.connectReject(new Error('bridge connection closed by disconnect'))
      this.connectReject = null
    }
    if (socket !== null) {
      socket.onopen = null
      socket.onmessage = null
      socket.onclose = null
      socket.onerror = null
      try {
        socket.close(1000, 'client disconnect')
      } catch {
        // Already closed or closing; nothing to clean up.
      }
    }
  }

  private stopHeartbeat(clearIntervalFn: typeof clearInterval): void {
    if (this.heartbeat !== null) {
      clearIntervalFn(this.heartbeat)
      this.heartbeat = null
    }
  }

  private emitActivity(activity: BridgeActivity): void {
    this.options.onActivity?.(activity)
  }

  private sendReply(id: unknown, ok: boolean, result?: unknown, error?: string): void {
    const socket = this.socket
    if (socket === null) return
    const frame = ok
      ? { kind: 'reply', id, ok: true, result: result ?? null }
      : { kind: 'reply', id, ok: false, error: error ?? 'request failed' }
    try {
      socket.send(JSON.stringify(frame))
    } catch {
      // The server side will time the request out if the socket vanished.
    }
  }

  private handleRequest(frame: JsonObject): void {
    const id = frame.id
    if (typeof id !== 'string' && typeof id !== 'number') return
    const method = typeof frame.method === 'string' ? frame.method : ''
    const args = isJsonObject(frame.args) ? frame.args : {}
    if (!ALLOWED_METHODS.has(method)) {
      this.sendReply(id, false, undefined, `method "${method}" is not allowed on the live bridge`)
      return
    }
    const surface = (this.options.surface ?? defaultSurface)()
    const call = isJsonObject(frame.call) ? frame.call : null
    const internal = call?.internal === true
    const tool = typeof call?.tool === 'string' ? call.tool : TOOL_BY_METHOD[method] ?? method
    const callSteps = typeof call?.steps === 'number' ? call.steps : undefined
    const tab = this.tabId
    const scriptSteps = Array.isArray(frame.args)
      ? frame.args
      : Array.isArray(args.steps) ? args.steps : null
    const steps = callSteps ?? (method === 'guardedStep'
      ? 1
      : method === 'script'
        ? (scriptSteps === null ? undefined : scriptSteps.length)
        : undefined)
    const before = inspectOf(surface)
    if (!internal) {
      this.emitActivity({
        kind: 'start',
        tool,
        tab,
        ...(steps !== undefined && { steps }),
        ...(hashOf(before) !== undefined && { beforeHash: hashOf(before) }),
      })
    }
    if (method === 'idle') {
      void this.runIdleRequest(id, surface, internal, tool, tab, steps, before)
      return
    }
    if (method === 'script') {
      void this.handleScript(id, surface, frame.args, args, internal, tool, tab, steps, before)
      return
    }
    // Call directly so the guardedStep apply never yields to the event loop.
    this.runSyncRequest(method, surface, args, id, tool, tab, steps, before, internal)
  }

  private runSyncRequest(
    method: string,
    surface: DriveSurface | undefined,
    args: JsonObject,
    id: string | number,
    tool: string,
    tab: string | null,
    steps: number | undefined,
    before: unknown,
    internal: boolean,
  ): void {
    let result: unknown
    try {
      if (surface === undefined) throw new Error('no live surface is installed')
      if (method === 'inspect') result = surface.inspect()
      else if (method === 'commands') result = surface.commands()
      else if (method === 'guardedStep') {
        result = surface.guardedStep(
          args.step,
          typeof args.expectedDocHash === 'string' ? args.expectedDocHash : undefined,
          typeof args.expectedAuthoredHash === 'string' ? args.expectedAuthoredHash : undefined,
        )
      } else throw new Error(`unsupported method "${method}"`)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      this.sendReply(id, false, undefined, message)
      if (!internal) {
        this.emitActivity({ kind: 'error', tool, tab, ...(steps !== undefined && { steps }), error: message })
      }
      return
    }
    const after = inspectOf(surface)
    const beforeUndo = undoLengthOf(before)
    const afterUndo = undoLengthOf(after)
    const undoEntries = beforeUndo !== undefined && afterUndo !== undefined
      ? afterUndo - beforeUndo
      : undefined
    const refused = isJsonObject(result) && result.ok === false
    const resultError = refused && isJsonObject(result) && isJsonObject(result.error)
      ? (typeof result.error.message === 'string' ? result.error.message : undefined)
      : undefined
    // guardedStep carries the synchronous post-apply hashes and the per-step
    // undo delta beside the outcome so the server can reject a human edit that
    // lands during the following idle/settle.
    const wireResult = method === 'guardedStep'
      ? {
          outcome: result,
          afterDocHash: sessionHashOf(after, 'docHash'),
          afterAuthoredHash: sessionHashOf(after, 'authoredHash'),
          undoEntries: undoEntries ?? 0,
        }
      : result
    this.sendReply(id, true, wireResult)
    if (internal) return
    const beforeHash = hashOf(before)
    const afterHash = hashOf(after)
    this.emitActivity({
      kind: refused ? 'refused' : 'complete',
      tool,
      tab,
      ...(steps !== undefined && { steps }),
      ...(beforeHash !== undefined && { beforeHash }),
      ...(afterHash !== undefined && { afterHash }),
      ...(undoEntries !== undefined && { undoEntries }),
      ...(resultError !== undefined && { error: resultError }),
    })
  }

  private async runIdleRequest(
    id: string | number,
    surface: DriveSurface | undefined,
    internal: boolean,
    tool: string,
    tab: string | null,
    steps: number | undefined,
    before: unknown,
  ): Promise<void> {
    try {
      if (surface === undefined) throw new Error('no live surface is installed')
      await surface.idle()
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      this.sendReply(id, false, undefined, message)
      if (!internal) {
        this.emitActivity({ kind: 'error', tool, tab, ...(steps !== undefined && { steps }), error: message })
      }
      return
    }
    const after = inspectOf(surface)
    const beforeUndo = undoLengthOf(before)
    const afterUndo = undoLengthOf(after)
    const undoEntries = beforeUndo !== undefined && afterUndo !== undefined
      ? afterUndo - beforeUndo
      : undefined
    this.sendReply(id, true, null)
    if (internal) return
    const beforeHash = hashOf(before)
    const afterHash = hashOf(after)
    this.emitActivity({
      kind: 'complete',
      tool,
      tab,
      ...(steps !== undefined && { steps }),
      ...(beforeHash !== undefined && { beforeHash }),
      ...(afterHash !== undefined && { afterHash }),
      ...(undoEntries !== undefined && { undoEntries }),
    })
  }

  private async handleScript(
    id: string | number,
    surface: DriveSurface | undefined,
    rawArgs: unknown,
    args: JsonObject,
    internal: boolean,
    tool: string,
    tab: string | null,
    stepsCount: number | undefined,
    before: unknown,
  ): Promise<void> {
    const rawSteps = Array.isArray(rawArgs)
      ? rawArgs
      : Array.isArray(args.steps) ? args.steps : null
    const fail = (message: string): void => {
      this.sendReply(id, false, undefined, message)
      if (!internal) {
        this.emitActivity({
          kind: 'refused',
          tool,
          tab,
          ...(stepsCount !== undefined && { steps: stepsCount }),
          error: message,
        })
      }
    }
    if (rawSteps === null) {
      fail('script steps must be an array')
      return
    }
    if (surface === undefined) {
      fail('no live surface is installed')
      return
    }
    // The live script path never reaches surface.script: every step is
    // classified with the shared rule and mutations go through guardedStep
    // chained on expected hashes.
    const classifications: Array<Extract<ReturnType<typeof classifyLiveStep>, { ok: true }>> = []
    for (let index = 0; index < rawSteps.length; index++) {
      const classified = classifyLiveStep(rawSteps[index], index)
      if (!classified.ok) {
        fail(classified.message)
        return
      }
      classifications.push(classified)
    }
    let baselineDoc = typeof args.expectedDocHash === 'string'
      ? args.expectedDocHash
      : sessionHashOf(before, 'docHash')
    let baselineAuthored = typeof args.expectedAuthoredHash === 'string'
      ? args.expectedAuthoredHash
      : sessionHashOf(before, 'authoredHash')
    let lastInspection = before
    const outcomes: ScriptStepOutcome[] = []
    let totalUndo = 0
    let error: string | undefined
    for (let index = 0; index < rawSteps.length; index++) {
      const step = rawSteps[index]
      let outcome: ScriptStepOutcome
      try {
        outcome = surface.guardedStep(step, baselineDoc, baselineAuthored)
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        fail(message)
        return
      }
      const afterApply = inspectOf(surface)
      const stepOutcome: ScriptStepOutcome = { ...outcome, index }
      outcomes.push(stepOutcome)
      const stepUndo = (undoLengthOf(afterApply) ?? 0) - (undoLengthOf(lastInspection) ?? 0)
      totalUndo += Math.max(0, stepUndo)
      if (stepOutcome.ok === false && isJsonObject(stepOutcome.error) && stepOutcome.error.code === 'guard') {
        error = `guard: ${String(stepOutcome.error.message)}`
        lastInspection = afterApply
        break
      }
      try {
        await surface.idle()
      } catch (e) {
        error = e instanceof Error ? e.message : String(e)
        lastInspection = afterApply
        break
      }
      const settled = inspectOf(surface)
      const postAuthored = sessionHashOf(afterApply, 'authoredHash')
      const postDoc = sessionHashOf(afterApply, 'docHash')
      if (postAuthored !== null && sessionHashOf(settled, 'authoredHash') !== postAuthored) {
        error = 'guard: authoredHash changed during post-step settle'
        lastInspection = settled
        break
      }
      if (postAuthored === null && postDoc !== null && sessionHashOf(settled, 'docHash') !== postDoc) {
        error = 'guard: docHash changed during post-step settle'
        lastInspection = settled
        break
      }
      lastInspection = settled
      baselineDoc = sessionHashOf(settled, 'docHash')
      baselineAuthored = sessionHashOf(settled, 'authoredHash')
      if (stepOutcome.ok === false && classifications[index].continueOnError !== true) break
    }
    const ok = error === undefined && outcomes.length === rawSteps.length && outcomes.every(outcome => outcome.ok)
    const result: JsonObject = { ok, steps: outcomes }
    if (error !== undefined) result.error = error
    this.sendReply(id, true, result)
    if (internal) return
    const beforeHash = hashOf(before)
    const afterHash = hashOf(lastInspection)
    const failedMessage = error
      ?? (outcomes.find(outcome => !outcome.ok)?.error?.message)
    this.emitActivity({
      kind: ok ? 'complete' : 'refused',
      tool,
      tab,
      steps: stepsCount ?? rawSteps.length,
      ...(beforeHash !== undefined && { beforeHash }),
      ...(afterHash !== undefined && { afterHash }),
      undoEntries: totalUndo,
      ...(failedMessage !== undefined && { error: failedMessage }),
    })
  }
}

function defaultWebSocketFor(): BridgeWebSocketCtor {
  return defaultWebSocket()
}

export function createBridgeClient(options: BridgeClientOptions = {}): BridgeClient {
  return new BridgeClient(options)
}
