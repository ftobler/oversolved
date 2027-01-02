// The live MCP bridge connect panel, mounted by Part.tsx only behind the
// DRIVE_ENABLED gate. The connection string is never persisted and never
// auto-connected: every page load needs a fresh paste. The token is cleared
// from the input after the attempt and is never echoed in an error.

import { useState, type FormEvent } from 'react'
import type { BridgeActivity } from '@/drive/bridgeClient'
import { StatusMessage } from '@/components/shared/StatusMessage'

export interface BridgeUiState {
  status: 'disconnected' | 'connecting' | 'connected'
  tabId: string | null
  docId: string | null
  error: string | null
  activities: BridgeActivity[]
  running: boolean
  activeCalls: number
}

export interface PartBridgeConnectProps {
  state: BridgeUiState
  onConnect: (connectionString: string) => Promise<void>
  onDisconnect: () => void
}

function activitySummary(activity: BridgeActivity): string {
  const parts: string[] = [activity.tool, activity.kind]
  if (activity.steps !== undefined) {
    parts.push(`${activity.steps} step${activity.steps === 1 ? '' : 's'}`)
  }
  if (activity.undoEntries !== undefined) parts.push(`undo ${activity.undoEntries}`)
  if (activity.error !== undefined && activity.error.length > 0) parts.push(activity.error)
  return parts.join(' ')
}

export function PartBridgeConnect({ state, onConnect, onDisconnect }: PartBridgeConnectProps) {
  const [connectionString, setConnectionString] = useState('')

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const pasted = connectionString
    try {
      await onConnect(pasted)
    } finally {
      // Clear after every attempt, success or failure: the string is consent
      // for one connection and must not linger in the field.
      setConnectionString('')
    }
  }

  const connected = state.status === 'connected'
  const busy = state.status === 'connecting'
  const actions = state.activities.slice(-12)

  return (
    <section className="part-bridge-connect" aria-label="Live MCP bridge">
      <h2 className="bridge-title">Live MCP bridge</h2>
      <form className="bridge-connect-form" onSubmit={event => { void handleSubmit(event) }}>
        <label className="bridge-connect-label">
          Connection string
          <input
            className="bridge-connect-input"
            type="text"
            value={connectionString}
            placeholder="oversolved-agent://127.0.0.1:5123?token=..."
            autoComplete="off"
            spellCheck={false}
            onChange={event => setConnectionString(event.target.value)}
          />
        </label>
        <button type="submit" disabled={connected || busy || connectionString.trim().length === 0}>
          Connect
        </button>
        <button type="button" disabled={!connected && !busy} onClick={onDisconnect}>
          Disconnect
        </button>
      </form>
      <div className="bridge-status" role="status">
        {connected
          ? (
            <span>
              Connected: <span className="bridge-tab-id">{state.tabId}</span> on document
              {' '}
              <span className="bridge-doc-id">{state.docId ?? 'none'}</span>
            </span>
          )
          : busy ? 'Connecting...' : 'Disconnected'}
      </div>
      {state.error !== null && (
        <StatusMessage mark={{ level: 'error', message: state.error }} />
      )}
      {connected && (
        <div className="bridge-presence">{state.running ? 'Agent active' : 'Agent idle'}</div>
      )}
      <ul className="bridge-actions" aria-label="Agent actions">
        {actions.map((activity, index) => (
          <li key={`${index}-${activity.kind}-${activity.tool}`}>{activitySummary(activity)}</li>
        ))}
      </ul>
    </section>
  )
}

export default PartBridgeConnect
