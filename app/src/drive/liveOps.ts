// The live bridge operations over a tab transport. Everything here is pure
// TypeScript behind the injected transport, so the live tool contract and its
// guards can be driven by a fake tab in tests; the Node WebSocket registry in
// scripts/tabRegistry.ts is the real transport, and the browser client speaks
// the same request/reply frames.

import type { McpToolPayload } from '@/drive/mcpServer'
import type { LiveOps, LiveRunRequest } from '@/drive/liveMcpServer'
import type { ScriptStepOutcome } from '@/drive/scriptRunner'
import { preScanLiveSteps } from '@/drive/liveSteps'

export type LiveTabMethod = 'inspect' | 'script' | 'commands' | 'idle' | 'guardedStep'

export interface LiveCallContext {
  id: string
  tool: string
  steps?: number
  internal?: boolean
}

export interface LiveTabConnection {
  id: string
  url: string
  connectedAt: number
  lastSeen: number
  stale?: boolean
  lastFailure?: string | null
}

export type LiveRequestResult =
  | { ok: true; result: unknown }
  | { ok: false; error: string }

export interface LiveTabTransport {
  connectedTabs(): LiveTabConnection[]
  request(
    tabId: string,
    method: LiveTabMethod,
    args: unknown,
    timeoutMs?: number,
    call?: LiveCallContext,
  ): Promise<LiveRequestResult>
  emitActivity(tabId: string | null, payload: Record<string, unknown>): void
}

export interface LiveOpsOptions {
  tabsTimeoutMs?: number
  requestTimeoutMs?: number
}

type JsonRecord = Record<string, unknown>

interface CallState {
  id: string
  tool: string
  tab: string | null
  steps?: number
}

interface GuardedStepReply {
  outcome: ScriptStepOutcome
  afterDocHash: string | null
  afterAuthoredHash: string | null
  undoEntries: number | undefined
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function recordOf(value: unknown): JsonRecord {
  return isRecord(value) ? value : {}
}

function stringOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function sessionOf(inspection: JsonRecord): JsonRecord {
  return recordOf(inspection.session)
}

function editorOf(inspection: JsonRecord): JsonRecord {
  return recordOf(inspection.editor)
}

function undoLength(inspection: JsonRecord): number {
  const history = recordOf(sessionOf(inspection).history)
  return Array.isArray(history.undo) ? history.undo.length : 0
}

function hashOfInspection(inspection: JsonRecord): string | undefined {
  const session = sessionOf(inspection)
  const authored = stringOf(session.authoredHash)
  if (authored !== null) return authored
  return stringOf(session.docHash) ?? undefined
}

function hashesOfInspection(inspection: JsonRecord): { docHash: string | null; authoredHash: string | null } {
  const session = sessionOf(inspection)
  return {
    docHash: stringOf(session.docHash),
    authoredHash: stringOf(session.authoredHash),
  }
}

function openStateProblem(inspection: JsonRecord): string | null {
  const session = sessionOf(inspection)
  const editor = editorOf(inspection)
  const sessionEdit = stringOf(session.editingFeatureId)
  if (sessionEdit !== null) return `feature edit is open on "${sessionEdit}"`
  const editorEdit = stringOf(editor.editingFeatureId)
  if (editorEdit !== null) return `feature edit is open on "${editorEdit}"`
  const transactions = Array.isArray(session.transactions) ? session.transactions : []
  if (transactions.length > 0) {
    const first = recordOf(transactions[0])
    return `transaction ${stringOf(first.kind) ?? 'unknown'} "${stringOf(first.id) ?? ''}" is open`
  }
  const activePickField = recordOf(editor.activePickField)
  if (Object.keys(activePickField).length > 0) {
    return `pick field "${stringOf(activePickField.field) ?? ''}" on feature `
      + `"${stringOf(activePickField.featureId) ?? ''}" is active`
  }
  const drawPointCount = numberOf(editor.drawPointCount)
  if (drawPointCount > 0) return `sketch draw is in progress (${drawPointCount} point(s))`
  const dimensionPickCount = numberOf(editor.dimensionPickCount)
  if (dimensionPickCount > 0) return `dimension pick is in progress (${dimensionPickCount} pick(s))`
  return null
}

function outcomeFrom(raw: unknown, index: number, step: unknown): ScriptStepOutcome | null {
  if (!isRecord(raw) || typeof raw.ok !== 'boolean') return null
  const mutation = isRecord(step) ? recordOf(step.mutation) : {}
  const id = typeof raw.id === 'string'
    ? raw.id
    : typeof mutation.type === 'string' ? mutation.type : 'invalid-step'
  const createdIds = Array.isArray(raw.createdIds)
    ? raw.createdIds.filter((entry): entry is string => typeof entry === 'string')
    : []
  return {
    ...(raw as Partial<ScriptStepOutcome>),
    index,
    kind: 'mutation',
    id,
    ok: raw.ok,
    createdIds,
  } as ScriptStepOutcome
}

// The browser client sends the guardedStep outcome beside the hashes it read
// synchronously right after the apply and the client-side undo delta for that
// one step. Older/raw fakes may send the outcome alone; the hashes are then
// unknown and the server cannot verify the settle window.
function parseGuardedStepReply(raw: unknown, index: number, step: unknown): GuardedStepReply | null {
  if (!isRecord(raw)) return null
  if (isRecord(raw.outcome)) {
    const outcome = outcomeFrom(raw.outcome, index, step)
    if (outcome === null) return null
    return {
      outcome,
      afterDocHash: stringOf(raw.afterDocHash),
      afterAuthoredHash: stringOf(raw.afterAuthoredHash),
      undoEntries: typeof raw.undoEntries === 'number' && Number.isFinite(raw.undoEntries)
        ? raw.undoEntries
        : undefined,
    }
  }
  const legacy = { ...raw }
  const afterDocHash = stringOf(legacy.afterDocHash)
  const afterAuthoredHash = stringOf(legacy.afterAuthoredHash)
  const undoEntries = typeof legacy.undoEntries === 'number' && Number.isFinite(legacy.undoEntries)
    ? legacy.undoEntries
    : undefined
  delete legacy.afterDocHash
  delete legacy.afterAuthoredHash
  delete legacy.undoEntries
  const outcome = outcomeFrom(legacy, index, step)
  if (outcome === null) return null
  return { outcome, afterDocHash, afterAuthoredHash, undoEntries }
}

function isGuardOutcome(outcome: ScriptStepOutcome): boolean {
  return outcome.ok === false && outcome.error?.code === 'guard'
}

function postApplyMismatch(
  settled: JsonRecord,
  afterDocHash: string | null,
  afterAuthoredHash: string | null,
): string | null {
  const session = sessionOf(settled)
  const liveAuthored = stringOf(session.authoredHash)
  const liveDoc = stringOf(session.docHash)
  if (afterAuthoredHash !== null) {
    if (liveAuthored !== afterAuthoredHash) {
      return `authoredHash changed during post-step settle: post-apply "${afterAuthoredHash}", `
        + `live "${liveAuthored ?? 'null'}" (a human edit landed during the settle)`
    }
    // A matching authored hash means the solve write-back only, so docHash is
    // allowed to move. Without an authored hash, docHash is the only guard.
    return null
  }
  if (afterDocHash !== null && liveDoc !== afterDocHash) {
    return `docHash changed during post-step settle: post-apply "${afterDocHash}", `
      + `live "${liveDoc ?? 'null'}" (a human edit landed during the settle)`
  }
  return null
}

function timeoutMessage(error: string): boolean {
  return /did not answer within|timed out/i.test(error)
}

async function raceTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>(resolve => {
        timer = setTimeout(() => resolve(fallback()), timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export function createLiveOps(transport: LiveTabTransport, options: LiveOpsOptions = {}): LiveOps {
  const tabsTimeoutMs = options.tabsTimeoutMs ?? 2000
  const requestTimeoutMs = options.requestTimeoutMs ?? 30_000
  // Last successful inspect per tab: only for stale listings, never pushed.
  const lastInspect = new Map<string, JsonRecord>()
  // Per-tab transport staleness: a timeout marks the tab stale and any
  // successful reply clears it. The registry keeps the same state for the
  // frame transport; this copy also covers the pure transport fakes.
  const staleTabs = new Map<string, string>()
  let callCounter = 0

  const nextCall = (tool: string, tab: string | null, steps?: number): CallState => ({
    id: `call_${++callCounter}`,
    tool,
    tab,
    ...(steps !== undefined && { steps }),
  })

  const requestCall = (call: CallState): LiveCallContext => ({
    id: call.id,
    tool: call.tool,
    ...(call.steps !== undefined && { steps: call.steps }),
    internal: true,
  })

  const emitStart = (call: CallState): void => {
    transport.emitActivity(call.tab, {
      kind: 'start',
      tool: call.tool,
      tab: call.tab,
      ...(call.steps !== undefined && { steps: call.steps }),
    })
  }

  const emitTerminal = (
    call: CallState,
    kind: 'complete' | 'refused' | 'error',
    fields: {
      beforeHash?: string | undefined
      afterHash?: string | undefined
      undoEntries?: number | undefined
      error?: string | undefined
    } = {},
  ): void => {
    transport.emitActivity(call.tab, {
      kind,
      tool: call.tool,
      tab: call.tab,
      ...(call.steps !== undefined && { steps: call.steps }),
      ...(fields.beforeHash !== undefined && { beforeHash: fields.beforeHash }),
      ...(fields.afterHash !== undefined && { afterHash: fields.afterHash }),
      ...(fields.undoEntries !== undefined && { undoEntries: fields.undoEntries }),
      ...(fields.error !== undefined && { error: fields.error }),
    })
  }

  const recordTransportResult = (tab: string, result: LiveRequestResult): void => {
    if (result.ok) {
      staleTabs.delete(tab)
      return
    }
    if (timeoutMessage(result.error)) staleTabs.set(tab, result.error)
  }

  const connectionStale = (tab: string): boolean => {
    if (staleTabs.has(tab)) return true
    return transport.connectedTabs().some(entry => entry.id === tab && entry.stale === true)
  }

  const call = async (
    tab: string,
    method: LiveTabMethod,
    args: unknown,
    timeoutMs: number,
    context: LiveCallContext,
  ): Promise<LiveRequestResult> => {
    let pending: Promise<LiveRequestResult>
    try {
      pending = transport.request(tab, method, args, timeoutMs, context)
    } catch (e) {
      const result: LiveRequestResult = { ok: false, error: e instanceof Error ? e.message : String(e) }
      recordTransportResult(tab, result)
      return result
    }
    const result = await raceTimeout(
      pending.catch((e: unknown): LiveRequestResult => ({
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      })),
      timeoutMs,
      (): LiveRequestResult => ({ ok: false, error: `tab "${tab}" did not answer within ${timeoutMs} ms` }),
    )
    recordTransportResult(tab, result)
    return result
  }

  const inspectTab = async (
    tab: string,
    timeoutMs: number,
    context: LiveCallContext,
  ): Promise<{ ok: true; inspection: JsonRecord } | { ok: false; error: string }> => {
    const reply = await call(tab, 'inspect', {}, timeoutMs, context)
    if (!reply.ok) return reply
    if (!isRecord(reply.result)) {
      return { ok: false, error: `tab "${tab}" returned an invalid inspect reply` }
    }
    lastInspect.set(tab, reply.result)
    return { ok: true, inspection: reply.result }
  }

  const settleAndInspect = async (
    tab: string,
    context: LiveCallContext,
  ): Promise<{ ok: true; inspection: JsonRecord } | { ok: false; error: string }> => {
    const idle = await call(tab, 'idle', {}, requestTimeoutMs, context)
    if (!idle.ok) return idle
    return inspectTab(tab, requestTimeoutMs, context)
  }

  const connectedTab = (tab: string): boolean =>
    transport.connectedTabs().some(entry => entry.id === tab)

  const missingTabPayload = (tab: string): McpToolPayload => ({
    ok: false,
    tab,
    error: `tab "${tab}" is not connected`,
  })

  const tabs = async (): Promise<McpToolPayload> => {
    const callState = nextCall('live_tabs', null)
    emitStart(callState)
    try {
      const connected = transport.connectedTabs()
      const inspected = await Promise.all(connected.map(async (connection, index) => {
        const context: LiveCallContext = {
          id: `${callState.id}:${index}`,
          tool: callState.tool,
          internal: true,
        }
        const result = await inspectTab(connection.id, tabsTimeoutMs, context)
        return { connection, result }
      }))
      const rows = inspected.map(({ connection, result }) => {
        if (result.ok) {
          const session = sessionOf(result.inspection)
          const solve = recordOf(session.solve)
          return {
            id: connection.id,
            url: connection.url,
            docId: stringOf(session.docId),
            editor: 'part',
            connectedAt: connection.connectedAt,
            lastSeen: connection.lastSeen,
            dirty: session.dirty === true,
            solve: { pending: solve.pending === true, running: solve.running === true },
            stale: false,
            lastKnown: null,
            lastFailure: null,
          }
        }
        const cached = lastInspect.get(connection.id) ?? null
        return {
          id: connection.id,
          url: connection.url,
          docId: cached === null ? null : stringOf(sessionOf(cached).docId),
          stale: true,
          lastKnown: cached,
          lastFailure: result.error,
        }
      })
      const counts = new Map<string, number>()
      for (const row of rows) {
        if (row.docId === null) continue
        counts.set(row.docId, (counts.get(row.docId) ?? 0) + 1)
      }
      const marked = rows.map(row => {
        const shared = row.docId !== null && (counts.get(row.docId) ?? 0) > 1
        if (row.stale) {
          return {
            id: row.id,
            url: row.url,
            docId: row.docId,
            stale: true,
            lastKnown: row.lastKnown,
            ...(row.lastFailure !== null && { lastFailure: row.lastFailure }),
            ...(shared && { sharedDoc: true }),
          }
        }
        return {
          id: row.id,
          url: row.url,
          docId: row.docId,
          editor: row.editor,
          connectedAt: row.connectedAt,
          lastSeen: row.lastSeen,
          dirty: row.dirty,
          solve: row.solve,
          stale: false,
          ...(shared && { sharedDoc: true }),
        }
      })
      emitTerminal(callState, 'complete', { undoEntries: 0 })
      return { ok: true, tabs: marked }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      emitTerminal(callState, 'error', { error: message, undoEntries: 0 })
      throw e
    }
  }

  const inspect = async (tab: string): Promise<McpToolPayload> => {
    if (!connectedTab(tab)) {
      const payload = missingTabPayload(tab)
      const callState = nextCall('live_inspect', tab)
      emitTerminal(callState, 'refused', { error: String(payload.error), undoEntries: 0 })
      return payload
    }
    const callState = nextCall('live_inspect', tab)
    emitStart(callState)
    const settled = await settleAndInspect(tab, requestCall(callState))
    if (!settled.ok) {
      const stale = connectionStale(tab)
      emitTerminal(callState, 'error', { error: settled.error, undoEntries: 0 })
      return { ok: false, tab, stale, error: settled.error }
    }
    emitTerminal(callState, 'complete', {
      afterHash: hashOfInspection(settled.inspection),
      undoEntries: 0,
    })
    return { ok: true, tab, stale: false, ...settled.inspection }
  }

  const selection = async (tab: string): Promise<McpToolPayload> => {
    if (!connectedTab(tab)) {
      const payload = missingTabPayload(tab)
      const callState = nextCall('live_selection', tab)
      emitTerminal(callState, 'refused', { error: String(payload.error), undoEntries: 0 })
      return payload
    }
    const callState = nextCall('live_selection', tab)
    emitStart(callState)
    const settled = await settleAndInspect(tab, requestCall(callState))
    if (!settled.ok) {
      const stale = connectionStale(tab)
      emitTerminal(callState, 'error', { error: settled.error, undoEntries: 0 })
      return { ok: false, tab, stale, error: settled.error }
    }
    const inspection = settled.inspection
    const session = sessionOf(inspection)
    const editor = editorOf(inspection)
    const activePickField = isRecord(editor.activePickField) ? editor.activePickField : null
    const sessionEditing = stringOf(session.editingFeatureId)
    const editorEditing = stringOf(editor.editingFeatureId)
    const editingFeatureId = editorEditing ?? sessionEditing
    const belongsTo = activePickField !== null
      ? 'pick-field'
      : (sessionEditing !== null || editorEditing !== null) ? 'edit' : null
    const afterHash = hashOfInspection(inspection)
    emitTerminal(callState, 'complete', { afterHash, undoEntries: 0 })
    return {
      ok: true,
      tab,
      stale: false,
      normalSelection: Array.isArray(editor.normalSelection)
        ? editor.normalSelection.filter((entry): entry is string => typeof entry === 'string')
        : [],
      hoveredSelectionId: stringOf(editor.hoveredSelectionId),
      hoveredVertexId: stringOf(editor.hoveredVertexId),
      activeTool: stringOf(editor.activeTool),
      editingFeatureId,
      rollbackPosition: typeof editor.rollbackPosition === 'number' ? editor.rollbackPosition : null,
      activePickField,
      drawPointCount: numberOf(editor.drawPointCount),
      dimensionPickCount: numberOf(editor.dimensionPickCount),
      docHash: stringOf(session.docHash),
      authoredHash: stringOf(session.authoredHash),
      solve: isRecord(session.solve) ? session.solve : null,
      belongsTo,
    }
  }

  const commands = async (tab: string): Promise<McpToolPayload> => {
    if (!connectedTab(tab)) {
      const payload = missingTabPayload(tab)
      const callState = nextCall('live_commands', tab)
      emitTerminal(callState, 'refused', { error: String(payload.error), undoEntries: 0 })
      return payload
    }
    const callState = nextCall('live_commands', tab)
    emitStart(callState)
    const reply = await call(tab, 'commands', {}, requestTimeoutMs, requestCall(callState))
    if (!reply.ok) {
      const stale = connectionStale(tab)
      emitTerminal(callState, 'error', { error: reply.error, undoEntries: 0 })
      return { ok: false, tab, stale, error: reply.error }
    }
    if (!Array.isArray(reply.result)) {
      const error = `tab "${tab}" returned an invalid command table`
      emitTerminal(callState, 'error', { error, undoEntries: 0 })
      return { ok: false, tab, error }
    }
    emitTerminal(callState, 'complete', { undoEntries: 0 })
    return { ok: true, tab, commands: reply.result }
  }

  const runPayload = (
    tab: string,
    inspection: JsonRecord | null,
    outcomes: ScriptStepOutcome[],
    undoEntries: number,
    error: string | undefined,
  ): McpToolPayload => {
    const session = inspection === null ? null : sessionOf(inspection)
    const payload: McpToolPayload = {
      ok: error === undefined && outcomes.every(outcome => outcome.ok),
      live: true,
      tab,
      docId: session === null ? null : stringOf(session.docId),
      docHash: session === null ? null : stringOf(session.docHash),
      authoredHash: session === null ? null : stringOf(session.authoredHash),
      steps: outcomes,
      session,
      editor: inspection === null ? null : editorOf(inspection),
      undoEntries,
    }
    if (error !== undefined) payload.error = error
    return payload
  }

  const executeRun = async (req: LiveRunRequest, callState: CallState): Promise<McpToolPayload> => {
    const tab = req.tab
    const steps = Array.isArray(req.steps) ? req.steps : []
    const context = requestCall(callState)
    const connected = transport.connectedTabs()
    const target = connected.find(entry => entry.id === tab)
    if (target === undefined) {
      return runPayload(tab, null, [], 0, `tab "${tab}" is not connected`)
    }

    // Guard 1: tab connected (above), the lock held by the HTTP layer, and no
    // other connected tab reporting the same docId. The target gets the full
    // request timeout; the other tabs get the short fan-out timeout and an
    // unanswered one is reported stale/unknown rather than skipped.
    const inspections = await Promise.all(connected.map(async entry => ({
      entry,
      result: await inspectTab(
        entry.id,
        entry.id === tab ? requestTimeoutMs : tabsTimeoutMs,
        context,
      ),
    })))
    const byTab = new Map<string, JsonRecord>()
    const failures = new Map<string, string>()
    for (const row of inspections) {
      if (row.result.ok) byTab.set(row.entry.id, row.result.inspection)
      else failures.set(row.entry.id, row.result.error)
    }
    const targetInspection = byTab.get(tab)
    if (targetInspection === undefined) {
      return runPayload(
        tab,
        null,
        [],
        0,
        `tab "${tab}" did not answer: ${failures.get(tab) ?? 'no inspect reply'}`,
      )
    }
    const unansweredOthers = inspections.filter(row => row.entry.id !== tab && !row.result.ok)
    if (unansweredOthers.length > 0) {
      const names = unansweredOthers.map(row => row.entry.id).join(', ')
      return runPayload(
        tab,
        targetInspection,
        [],
        0,
        `live_run cannot verify shared documents: other tab(s) ${names} are stale/unknown `
          + `(${unansweredOthers.map(row => failures.get(row.entry.id) ?? 'did not answer').join('; ')})`,
      )
    }
    const targetDocId = stringOf(sessionOf(targetInspection).docId)
    if (targetDocId !== null) {
      for (const row of inspections) {
        if (row.entry.id === tab || !row.result.ok) continue
        const otherDocId = stringOf(sessionOf(row.result.inspection).docId)
        if (otherDocId === targetDocId) {
          const error = `docId "${targetDocId}" is reported by tab "${tab}" and tab "${row.entry.id}"; `
            + 'refusing to write while the same document is open in two tabs'
          return runPayload(tab, targetInspection, [], 0, error)
        }
      }
    }

    // Guard 2: pre-scan every step before any step applies.
    if (steps.length === 0) {
      return runPayload(tab, targetInspection, [], 0, 'live_run needs at least one step')
    }
    const scanned = preScanLiveSteps(steps)
    const refused = scanned.find(entry => !entry.ok)
    if (refused !== undefined && !refused.ok) {
      return runPayload(tab, targetInspection, [], 0, refused.message)
    }
    const classifications = scanned as Array<Extract<typeof scanned[number], { ok: true }>>

    // Guard 3: idle and inspect, check the expected hashes and open state.
    const idle = await call(tab, 'idle', {}, requestTimeoutMs, context)
    if (!idle.ok) {
      return runPayload(tab, targetInspection, [], 0, `tab "${tab}" did not settle: ${idle.error}`)
    }
    const inspected = await inspectTab(tab, requestTimeoutMs, context)
    if (!inspected.ok) {
      return runPayload(tab, null, [], 0, `tab "${tab}" did not inspect: ${inspected.error}`)
    }
    let lastInspection = inspected.inspection
    const initialSession = sessionOf(lastInspection)
    const expectedDocHash = req.expectedDocHash
    const expectedAuthoredHash = req.expectedAuthoredHash
    if (expectedDocHash === undefined && expectedAuthoredHash === undefined) {
      return runPayload(tab, lastInspection, [], 0, 'live_run requires expectedDocHash or expectedAuthoredHash')
    }
    if (expectedDocHash !== undefined && initialSession.docHash !== expectedDocHash) {
      return runPayload(
        tab,
        lastInspection,
        [],
        0,
        `guard: expected docHash "${expectedDocHash}" does not match live docHash `
          + `"${stringOf(initialSession.docHash) ?? 'null'}"`,
      )
    }
    if (expectedAuthoredHash !== undefined && initialSession.authoredHash !== expectedAuthoredHash) {
      return runPayload(
        tab,
        lastInspection,
        [],
        0,
        `guard: expected authoredHash "${expectedAuthoredHash}" does not match live authoredHash `
          + `"${stringOf(initialSession.authoredHash) ?? 'null'}"`,
      )
    }
    const open = openStateProblem(lastInspection)
    if (open !== null) {
      return runPayload(tab, lastInspection, [], 0, `guard: ${open}`)
    }
    let baseline = hashesOfInspection(lastInspection)

    // Guard 4: one guardedStep at a time, each chained on the settled hashes
    // of the previous step, verified against the synchronous post-apply hashes
    // so a human edit during the settle is never adopted into the next baseline.
    const outcomes: ScriptStepOutcome[] = []
    let totalUndoEntries = 0
    let error: string | undefined
    let tabFailed = false
    let lastPostApply: { docHash: string | null; authoredHash: string | null } | null = null
    for (let index = 0; index < steps.length; index++) {
      const step = steps[index]
      const args = {
        step,
        ...(baseline.docHash !== null && { expectedDocHash: baseline.docHash }),
        ...(baseline.authoredHash !== null && { expectedAuthoredHash: baseline.authoredHash }),
      }
      const reply = await call(tab, 'guardedStep', args, requestTimeoutMs, context)
      if (!reply.ok) {
        error = `tab "${tab}" failed mid-run: ${reply.error}`
        tabFailed = true
        break
      }
      const parsed = parseGuardedStepReply(reply.result, index, step)
      if (parsed === null) {
        error = `tab "${tab}" returned a malformed guardedStep reply`
        tabFailed = true
        break
      }
      outcomes.push(parsed.outcome)
      const undoBeforeStep = undoLength(lastInspection)
      const settled = await settleAndInspect(tab, context)
      if (!settled.ok) {
        totalUndoEntries += parsed.undoEntries ?? 0
        error = `tab "${tab}" failed mid-run: ${settled.error}`
        tabFailed = true
        break
      }
      lastInspection = settled.inspection
      totalUndoEntries += parsed.undoEntries
        ?? Math.max(0, undoLength(lastInspection) - undoBeforeStep)
      const mismatch = postApplyMismatch(lastInspection, parsed.afterDocHash, parsed.afterAuthoredHash)
      if (mismatch !== null) {
        error = `guard: ${mismatch}`
        lastPostApply = { docHash: parsed.afterDocHash, authoredHash: parsed.afterAuthoredHash }
        break
      }
      lastPostApply = { docHash: parsed.afterDocHash, authoredHash: parsed.afterAuthoredHash }
      baseline = hashesOfInspection(lastInspection)
      if (!parsed.outcome.ok) {
        if (isGuardOutcome(parsed.outcome)) {
          error = `guard: ${parsed.outcome.error?.message ?? 'step refused by the browser guard'}`
          break
        }
        if (classifications[index].continueOnError !== true) break
      }
    }

    // Guard 5: settle and inspect the final state (unless the tab itself went
    // away mid-run), verifying the last step's post-apply hashes as well.
    if (!tabFailed && outcomes.length > 0) {
      const finalState = await settleAndInspect(tab, context)
      if (!finalState.ok) {
        if (error === undefined) error = `tab "${tab}" failed mid-run: ${finalState.error}`
      } else {
        lastInspection = finalState.inspection
        if (lastPostApply !== null) {
          const mismatch = postApplyMismatch(lastInspection, lastPostApply.docHash, lastPostApply.authoredHash)
          if (mismatch !== null && error === undefined) error = `guard: ${mismatch}`
        }
      }
    }

    const ok = error === undefined && outcomes.length === steps.length && outcomes.every(outcome => outcome.ok)
    const payload = runPayload(tab, lastInspection, outcomes, totalUndoEntries, error)
    payload.ok = ok
    return payload
  }

  const run = async (req: LiveRunRequest): Promise<McpToolPayload> => {
    const steps = Array.isArray(req.steps) ? req.steps : []
    const callState = nextCall('live_run', req.tab, steps.length)
    emitStart(callState)
    try {
      const payload = await executeRun(req, callState)
      const error = typeof payload.error === 'string' ? payload.error : undefined
      const terminalKind = payload.ok === true
        ? 'complete'
        : error !== undefined && /failed mid-run|did not answer|disconnected|did not settle|did not inspect|malformed/.test(error)
          ? 'error'
          : 'refused'
      const afterHash = typeof payload.authoredHash === 'string'
        ? payload.authoredHash
        : typeof payload.docHash === 'string' ? payload.docHash : undefined
      emitTerminal(callState, terminalKind, {
        afterHash,
        undoEntries: typeof payload.undoEntries === 'number' ? payload.undoEntries : 0,
        ...(error !== undefined && { error }),
      })
      return payload
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      emitTerminal(callState, 'error', { error: message, undoEntries: 0 })
      throw e
    }
  }

  return { tabs, inspect, selection, commands, run }
}
