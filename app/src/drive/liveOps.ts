// The live bridge operations over a tab transport. Everything here is pure
// TypeScript behind the injected transport, so the live tool contract and its
// guards can be driven by a fake tab in tests; the Node WebSocket registry in
// scripts/tabRegistry.ts is the real transport, and the browser client speaks
// the same request/reply frames.

import type { McpToolPayload } from '@/drive/mcpServer'
import type { LiveOps, LiveRunRequest } from '@/drive/liveMcpServer'
import type { ScriptStepOutcome } from '@/drive/scriptRunner'
import { classifyLiveStep } from '@/drive/liveSteps'

export type LiveTabMethod = 'inspect' | 'script' | 'commands' | 'idle' | 'guardedStep'

export interface LiveTabConnection {
  id: string
  url: string
  connectedAt: number
  lastSeen: number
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
  ): Promise<LiveRequestResult>
  emitActivity(tabId: string | null, payload: Record<string, unknown>): void
}

export interface LiveOpsOptions {
  tabsTimeoutMs?: number
  requestTimeoutMs?: number
}

type JsonRecord = Record<string, unknown>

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

function isGuardOutcome(outcome: ScriptStepOutcome): boolean {
  return outcome.ok === false && outcome.error?.code === 'guard'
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

  const call = async (
    tab: string,
    method: LiveTabMethod,
    args: unknown,
    timeoutMs: number,
  ): Promise<LiveRequestResult> => {
    let pending: Promise<LiveRequestResult>
    try {
      pending = transport.request(tab, method, args, timeoutMs)
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
    const result = await raceTimeout(
      pending.catch((e: unknown): LiveRequestResult => ({
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      })),
      timeoutMs,
      (): LiveRequestResult => ({ ok: false, error: `tab "${tab}" did not answer within ${timeoutMs} ms` }),
    )
    return result
  }

  const inspectTab = async (
    tab: string,
    timeoutMs = requestTimeoutMs,
  ): Promise<{ ok: true; inspection: JsonRecord } | { ok: false; error: string }> => {
    const reply = await call(tab, 'inspect', {}, timeoutMs)
    if (!reply.ok) return reply
    if (!isRecord(reply.result)) {
      return { ok: false, error: `tab "${tab}" returned an invalid inspect reply` }
    }
    lastInspect.set(tab, reply.result)
    return { ok: true, inspection: reply.result }
  }

  const settleAndInspect = async (
    tab: string,
  ): Promise<{ ok: true; inspection: JsonRecord } | { ok: false; error: string }> => {
    const idle = await call(tab, 'idle', {}, requestTimeoutMs)
    if (!idle.ok) return idle
    return inspectTab(tab, requestTimeoutMs)
  }

  const connectedTab = (tab: string): boolean =>
    transport.connectedTabs().some(entry => entry.id === tab)

  const activityRefusal = (
    tool: string,
    tab: string,
    error: string,
    extra: Record<string, unknown> = {},
  ): void => {
    transport.emitActivity(tab, { kind: 'refused', tool, tab, error, ...extra })
  }

  const missingTab = (tool: string, tab: string): McpToolPayload => {
    const error = `tab "${tab}" is not connected`
    activityRefusal(tool, tab, error)
    return { ok: false, tab, error }
  }

  const tabs = async (): Promise<McpToolPayload> => {
    const connected = transport.connectedTabs()
    const inspected = await Promise.all(connected.map(async connection => {
      const result = await inspectTab(connection.id, tabsTimeoutMs)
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
        }
      }
      const cached = lastInspect.get(connection.id) ?? null
      return {
        id: connection.id,
        url: connection.url,
        docId: cached === null ? null : stringOf(sessionOf(cached).docId),
        stale: true,
        lastKnown: cached,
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
        ...(shared && { sharedDoc: true }),
      }
    })
    return { ok: true, tabs: marked }
  }

  const inspect = async (tab: string): Promise<McpToolPayload> => {
    if (!connectedTab(tab)) return missingTab('live_inspect', tab)
    const settled = await settleAndInspect(tab)
    if (!settled.ok) return { ok: false, tab, error: settled.error }
    return { ok: true, tab, ...settled.inspection }
  }

  const selection = async (tab: string): Promise<McpToolPayload> => {
    if (!connectedTab(tab)) return missingTab('live_selection', tab)
    const settled = await settleAndInspect(tab)
    if (!settled.ok) return { ok: false, tab, error: settled.error }
    const inspection = settled.inspection
    const session = sessionOf(inspection)
    const editor = editorOf(inspection)
    const activePickField = isRecord(editor.activePickField) ? editor.activePickField : null
    const editingFeatureId = stringOf(editor.editingFeatureId)
    const belongsTo = activePickField !== null
      ? 'pick-field'
      : editingFeatureId !== null ? 'edit' : null
    return {
      ok: true,
      tab,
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
    if (!connectedTab(tab)) return missingTab('live_commands', tab)
    const reply = await call(tab, 'commands', {}, requestTimeoutMs)
    if (!reply.ok) return { ok: false, tab, error: reply.error }
    if (!Array.isArray(reply.result)) {
      return { ok: false, tab, error: `tab "${tab}" returned an invalid command table` }
    }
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

  const run = async (req: LiveRunRequest): Promise<McpToolPayload> => {
    const tab = req.tab
    const steps = Array.isArray(req.steps) ? req.steps : []
    const connected = transport.connectedTabs()
    const target = connected.find(entry => entry.id === tab)
    if (target === undefined) {
      const error = `tab "${tab}" is not connected`
      activityRefusal('live_run', tab, error, { steps: steps.length })
      return runPayload(tab, null, [], 0, error)
    }

    // Guard 1: tab connected (above), the lock held by the HTTP layer, and no
    // other connected tab reporting the same docId.
    const inspections = await Promise.all(connected.map(async entry => ({
      entry,
      result: await inspectTab(entry.id, tabsTimeoutMs),
    })))
    const byTab = new Map<string, JsonRecord>()
    const failures = new Map<string, string>()
    for (const row of inspections) {
      if (row.result.ok) byTab.set(row.entry.id, row.result.inspection)
      else failures.set(row.entry.id, row.result.error)
    }
    const targetInspection = byTab.get(tab)
    if (targetInspection === undefined) {
      const error = `tab "${tab}" did not answer: ${failures.get(tab) ?? 'no inspect reply'}`
      activityRefusal('live_run', tab, error, { steps: steps.length })
      return runPayload(tab, null, [], 0, error)
    }
    const targetDocId = stringOf(sessionOf(targetInspection).docId)
    if (targetDocId !== null) {
      for (const row of inspections) {
        if (row.entry.id === tab || !row.result.ok) continue
        const otherDocId = stringOf(sessionOf(row.result.inspection).docId)
        if (otherDocId === targetDocId) {
          const error = `docId "${targetDocId}" is reported by tab "${tab}" and tab "${row.entry.id}"; `
            + 'refusing to write while the same document is open in two tabs'
          activityRefusal('live_run', tab, error, { steps: steps.length })
          transport.emitActivity(row.entry.id, { kind: 'refused', tool: 'live_run', tab: row.entry.id, error, steps: steps.length })
          return runPayload(tab, targetInspection, [], 0, error)
        }
      }
    }

    // Guard 2: pre-scan every step before any step applies.
    if (steps.length === 0) {
      const error = 'live_run needs at least one step'
      activityRefusal('live_run', tab, error, { steps: 0 })
      return runPayload(tab, targetInspection, [], 0, error)
    }
    const classifications: Array<Extract<ReturnType<typeof classifyLiveStep>, { ok: true }>> = []
    for (let index = 0; index < steps.length; index++) {
      const classified = classifyLiveStep(steps[index], index)
      if (!classified.ok) {
        activityRefusal('live_run', tab, classified.message, { steps: steps.length })
        return runPayload(tab, targetInspection, [], 0, classified.message)
      }
      classifications.push(classified)
    }

    // Guard 3: idle and inspect, check the expected hashes and open state.
    const idle = await call(tab, 'idle', {}, requestTimeoutMs)
    if (!idle.ok) {
      const error = `tab "${tab}" did not settle: ${idle.error}`
      activityRefusal('live_run', tab, error, { steps: steps.length })
      return runPayload(tab, targetInspection, [], 0, error)
    }
    const inspected = await inspectTab(tab, requestTimeoutMs)
    if (!inspected.ok) {
      const error = `tab "${tab}" did not inspect: ${inspected.error}`
      activityRefusal('live_run', tab, error, { steps: steps.length })
      return runPayload(tab, null, [], 0, error)
    }
    let lastInspection = inspected.inspection
    const initialSession = sessionOf(lastInspection)
    const expectedDocHash = req.expectedDocHash
    const expectedAuthoredHash = req.expectedAuthoredHash
    if (expectedDocHash === undefined && expectedAuthoredHash === undefined) {
      const error = 'live_run requires expectedDocHash or expectedAuthoredHash'
      activityRefusal('live_run', tab, error, { steps: steps.length })
      return runPayload(tab, lastInspection, [], 0, error)
    }
    if (expectedDocHash !== undefined && initialSession.docHash !== expectedDocHash) {
      const error = `guard: expected docHash "${expectedDocHash}" does not match live docHash `
        + `"${stringOf(initialSession.docHash) ?? 'null'}"`
      activityRefusal('live_run', tab, error, { steps: steps.length })
      return runPayload(tab, lastInspection, [], 0, error)
    }
    if (expectedAuthoredHash !== undefined && initialSession.authoredHash !== expectedAuthoredHash) {
      const error = `guard: expected authoredHash "${expectedAuthoredHash}" does not match live authoredHash `
        + `"${stringOf(initialSession.authoredHash) ?? 'null'}"`
      activityRefusal('live_run', tab, error, { steps: steps.length })
      return runPayload(tab, lastInspection, [], 0, error)
    }
    const open = openStateProblem(lastInspection)
    if (open !== null) {
      const error = `guard: ${open}`
      activityRefusal('live_run', tab, error, { steps: steps.length })
      return runPayload(tab, lastInspection, [], 0, error)
    }
    const undoBefore = undoLength(lastInspection)
    let baseline = {
      docHash: stringOf(initialSession.docHash),
      authoredHash: stringOf(initialSession.authoredHash),
    }

    // Guard 4: one guardedStep at a time, each chained on the settled hashes
    // of the previous step.
    const outcomes: ScriptStepOutcome[] = []
    let error: string | undefined
    let tabFailed = false
    for (let index = 0; index < steps.length; index++) {
      const step = steps[index]
      const args = {
        step,
        ...(baseline.docHash !== null && { expectedDocHash: baseline.docHash }),
        ...(baseline.authoredHash !== null && { expectedAuthoredHash: baseline.authoredHash }),
      }
      const reply = await call(tab, 'guardedStep', args, requestTimeoutMs)
      if (!reply.ok) {
        error = `tab "${tab}" failed mid-run: ${reply.error}`
        tabFailed = true
        break
      }
      const outcome = outcomeFrom(reply.result, index, step)
      if (outcome === null) {
        error = `tab "${tab}" returned a malformed guardedStep reply`
        tabFailed = true
        break
      }
      outcomes.push(outcome)
      const settled = await settleAndInspect(tab)
      if (!settled.ok) {
        error = `tab "${tab}" failed mid-run: ${settled.error}`
        tabFailed = true
        break
      }
      lastInspection = settled.inspection
      const nextSession = sessionOf(lastInspection)
      baseline = {
        docHash: stringOf(nextSession.docHash),
        authoredHash: stringOf(nextSession.authoredHash),
      }
      if (!outcome.ok) {
        if (isGuardOutcome(outcome)) {
          error = `guard: ${outcome.error?.message ?? 'step refused by the browser guard'}`
          break
        }
        if (classifications[index].continueOnError !== true) break
      }
    }

    // Guard 5: settle and inspect the final state (unless the tab itself went
    // away mid-run).
    if (!tabFailed && outcomes.length > 0) {
      const finalState = await settleAndInspect(tab)
      if (!finalState.ok) {
        if (error === undefined) error = `tab "${tab}" failed mid-run: ${finalState.error}`
      } else {
        lastInspection = finalState.inspection
      }
    }

    const undoEntries = undoLength(lastInspection) - undoBefore
    const ok = error === undefined && outcomes.length === steps.length && outcomes.every(outcome => outcome.ok)
    const payload = runPayload(tab, lastInspection, outcomes, undoEntries, error)
    payload.ok = ok
    return payload
  }

  return { tabs, inspect, selection, commands, run }
}
