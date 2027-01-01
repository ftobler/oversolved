// The live MCP tool table and protocol configuration. The JSON-RPC protocol,
// validation and image-block handling stay in mcpServer.ts; this module only
// supplies the live tools, their argument parser and dispatch over LiveOps.
// The live server advertises no resources and names its tools with the `live_`
// prefix so a live write can never be confused with a headless run.

import {
  createMcpServer,
  McpInvalidParams,
  type McpServer,
  type McpToolDefinition,
  type McpToolPayload,
  type McpToolResult,
} from '@/drive/mcpServer'

export interface LiveTabRequest {
  tab: string
}

export interface LiveRunRequest extends LiveTabRequest {
  steps: unknown[]
  expectedDocHash?: string
  expectedAuthoredHash?: string
}

/** The live tool operations, one method per live tool. */
export interface LiveOps {
  tabs(): Promise<McpToolPayload>
  inspect(tab: string): Promise<McpToolPayload>
  selection(tab: string): Promise<McpToolPayload>
  commands(tab: string): Promise<McpToolPayload>
  run(req: LiveRunRequest): Promise<McpToolPayload>
}

const TAB_SCHEMA = {
  type: 'string',
  description: 'Connected browser tab id from live_tabs; there is no default tab.',
}

const selectSummary = 'Read-only. Calls idle(), then returns the live editor facts '
  + '(normalSelection, hoveredSelectionId, hoveredVertexId, activeTool, editingFeatureId, rollbackPosition, '
  + 'activePickField, drawPointCount, dimensionPickCount) plus docHash, authoredHash, solve state and belongsTo '
  + '("pick-field", "edit" or null). It never changes the selection.'

export const LIVE_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'live_tabs',
    description: 'List the connected browser tabs, inspecting each on demand. Returns each tab id, URL, docId, '
      + 'editor kind (part), connected and last-seen times, dirty flag and solve pending/running state. An '
      + 'unresponsive tab is listed stale with its last successful inspect as lastKnown. A tab whose docId is '
      + 'reported by another tab carries sharedDoc: true. No default tab is chosen or implied.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'live_inspect',
    description: 'Read-only. Calls idle() first, then returns the live inspect() readout (session, editor, probe) '
      + 'with docHash and authoredHash on the session.',
    inputSchema: {
      type: 'object',
      required: ['tab'],
      properties: { tab: TAB_SCHEMA },
      additionalProperties: false,
    },
  },
  {
    name: 'live_selection',
    description: selectSummary,
    inputSchema: {
      type: 'object',
      required: ['tab'],
      properties: { tab: TAB_SCHEMA },
      additionalProperties: false,
    },
  },
  {
    name: 'live_commands',
    description: 'Read-only. Part editor only: returns the live command table with id, label, shortcut, '
      + 'undoable when present, and the enabled verdict. No kind argument.',
    inputSchema: {
      type: 'object',
      required: ['tab'],
      properties: { tab: TAB_SCHEMA },
      additionalProperties: false,
    },
  },
  {
    name: 'live_run',
    description: 'Apply mutation steps to the human\'s live part tab, one undo entry per step. Requires an '
      + 'explicit tab and at least one of expectedDocHash / expectedAuthoredHash; both supplied must match. '
      + 'Steps are mutation steps only: command steps, edit steps, fields file/file_id/fileId, selector steps and '
      + 'malformed steps are refused by name with the step index before any step applies. Also refused before any '
      + 'write while the same docId is open in another connected tab or while an edit, transaction, pick field, '
      + 'draw or dimension pick is open. Each step is re-checked against the prior baseline hashes in one '
      + 'synchronous browser task (guardedStep), then settled and re-inspected; a guard mismatch aborts the '
      + 'remaining steps and returns the applied prefix with the new hashes. A step that returns ok false stops '
      + 'the run unless it sets continueOnError. The reply carries live: true, ok, tab, docId, docHash, '
      + 'authoredHash, steps, session (with solve), editor and the undo history delta as undoEntries; there are no '
      + 'features, featureDeltas, frames or curves fields.',
    inputSchema: {
      type: 'object',
      required: ['tab', 'steps'],
      properties: {
        tab: TAB_SCHEMA,
        steps: {
          type: 'array',
          minItems: 1,
          items: { type: 'object' },
          description: 'Mutation steps only: [{ mutation: { type, ... } }], optional continueOnError per step.',
        },
        expectedDocHash: {
          type: 'string',
          description: 'Whole-document hash from live_inspect / a prior live_run reply.',
        },
        expectedAuthoredHash: {
          type: 'string',
          description: 'Authored hash, invariant under the solver write-back; recommended.',
        },
      },
      additionalProperties: false,
    },
  },
]

export const LIVE_INSTRUCTIONS = 'Oversolved live MCP bridge over the human\'s open browser tab. Every tool takes '
  + 'an explicit tab id from live_tabs; there is no default tab. Read-only tools are live_tabs, live_inspect, '
  + 'live_selection and live_commands. Writes go through live_run with mutation steps only, one undo entry per '
  + 'step, and require expectedDocHash or expectedAuthoredHash (prefer expectedAuthoredHash, which is invariant '
  + 'under the solve write-back). A live_run reply has live: true and carries only step outcomes plus the live '
  + 'inspect state and undoEntries: it does not report features, featureDeltas, frames or curves. Human selection '
  + 'is read only; the bridge never sets selection, clicks, moves the camera or undoes the human.'

function asObject(raw: unknown, what: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new McpInvalidParams(`${what} must be an object`)
  }
  return raw as Record<string, unknown>
}

function rejectUnknown(record: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new McpInvalidParams(`unknown field "${key}"`)
  }
}

function requireTab(record: Record<string, unknown>): string {
  const tab = record.tab
  if (typeof tab !== 'string' || tab.length === 0) {
    throw new McpInvalidParams('field "tab" is required and must be a non-empty string')
  }
  return tab
}

function optionalNonEmptyString(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.length === 0) {
    throw new McpInvalidParams(`field "${name}" must be a non-empty string`)
  }
  return value
}

function parseTabArgs(args: unknown): LiveTabRequest {
  const record = asObject(args ?? {}, 'arguments')
  rejectUnknown(record, ['tab'])
  return { tab: requireTab(record) }
}

function parseLiveRunArgs(args: unknown): LiveRunRequest {
  const record = asObject(args ?? {}, 'arguments')
  rejectUnknown(record, ['tab', 'steps', 'expectedDocHash', 'expectedAuthoredHash'])
  const tab = requireTab(record)
  if (!Array.isArray(record.steps)) throw new McpInvalidParams('field "steps" must be an array')
  const expectedDocHash = optionalNonEmptyString(record.expectedDocHash, 'expectedDocHash')
  const expectedAuthoredHash = optionalNonEmptyString(record.expectedAuthoredHash, 'expectedAuthoredHash')
  return {
    tab,
    steps: record.steps,
    ...(expectedDocHash !== undefined && { expectedDocHash }),
    ...(expectedAuthoredHash !== undefined && { expectedAuthoredHash }),
  }
}

async function callLiveTool(ops: LiveOps, name: string, args: unknown): Promise<McpToolResult> {
  switch (name) {
    case 'live_tabs': {
      const record = asObject(args ?? {}, 'arguments')
      rejectUnknown(record, [])
      return { payload: await ops.tabs() }
    }
    case 'live_inspect':
      return { payload: await ops.inspect(parseTabArgs(args).tab) }
    case 'live_selection':
      return { payload: await ops.selection(parseTabArgs(args).tab) }
    case 'live_commands':
      return { payload: await ops.commands(parseTabArgs(args).tab) }
    case 'live_run':
      return { payload: await ops.run(parseLiveRunArgs(args)) }
    default:
      throw new McpInvalidParams(`unknown tool "${name}"`)
  }
}

/** Build the live protocol handler: the shared JSON-RPC machinery with the
 *  live tool table, dispatch and no resources. */
export function createLiveMcpServer(ops: LiveOps): McpServer {
  return createMcpServer<LiveOps>(ops, {
    tools: LIVE_TOOLS,
    dispatch: callLiveTool,
    resources: 'none',
    instructions: LIVE_INSTRUCTIONS,
    serverName: 'oversolved-live-mcp',
  })
}
