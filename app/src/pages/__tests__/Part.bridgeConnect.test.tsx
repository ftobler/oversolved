// The live bridge connect panel is dev/test only, opt-in, and non-persistent.
// These tests pin the Part page wiring: DRIVE_ENABLED mounts the panel and
// never auto-connects, the connection string is cleared after every attempt and
// never stored, and the activity list and presence follow the onActivity
// contract including server-pushed refusal events.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'
import { resetCommandJournal } from '@/drive/journal'
import { useEditorState } from '@/hooks/useEditorState'

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: vi.fn().mockResolvedValue({ result: {}, bodies: {}, pick_bodies: {}, _build_state: null }),
}))

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule())

type Mode = 'register' | 'reject'

class FakeBrowserSocket {
  static instances: FakeBrowserSocket[] = []
  static mode: Mode = 'register'
  url: string
  readyState = 0
  sent: Array<Record<string, unknown>> = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event: { code?: number }) => void) | null = null
  onerror: (() => void) | null = null

  constructor(url: string) {
    this.url = url
    FakeBrowserSocket.instances.push(this)
    setTimeout(() => {
      this.readyState = 1
      this.onopen?.()
    }, 0)
  }

  send(raw: string): void {
    const frame = JSON.parse(raw) as Record<string, unknown>
    this.sent.push(frame)
    if (frame.kind !== 'auth') return
    if (FakeBrowserSocket.mode === 'reject') {
      setTimeout(() => {
        this.readyState = 3
        this.onclose?.({ code: 1008 })
      }, 0)
      return
    }
    setTimeout(() => {
      this.onmessage?.({ data: JSON.stringify({ kind: 'registered', tabId: 'tab_1_abcd' }) })
    }, 0)
  }

  close(): void {
    this.closed = true
    this.readyState = 3
  }

  serverSend(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/documents/doc-1']}>
      <Routes>
        <Route path="/documents/:uuid" element={<Part />} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  )
}

async function openBridgePanel(): Promise<void> {
  await screen.findByTitle('Feature mode')
  await screen.findByLabelText('Connection string')
}

describe('Part live bridge connect UI', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    FakeBrowserSocket.instances = []
    FakeBrowserSocket.mode = 'register'
    vi.stubGlobal('WebSocket', FakeBrowserSocket)
    partDocStoreMock()
    resetCommandJournal()
    useEditorState.setState({ activeTool: null, editingFeatureId: null, normalSelection: new Set() })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    delete (window as { __oversolved?: unknown }).__oversolved
  })

  it('renders under DRIVE_ENABLED, never auto-connects, and never persists the string', async () => {
    const localSet = vi.spyOn(Storage.prototype, 'setItem')
    try {
      renderPage()
      await openBridgePanel()
      expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument()
      expect(screen.getByText('Disconnected')).toBeInTheDocument()
      expect(FakeBrowserSocket.instances).toHaveLength(0)
      expect(localSet).not.toHaveBeenCalled()
    } finally {
      localSet.mockRestore()
    }
  })

  it('leaves the connect UI out of a production-mode module graph', async () => {
    vi.stubEnv('DEV', false)
    vi.stubEnv('MODE', 'production')
    vi.resetModules()
    try {
      const testUtils = await import('@/__tests__/test-utils')
      testUtils.partDocStoreMock()
      const { default: FreshPart } = await import('@/pages/Part')
      render(
        <MemoryRouter initialEntries={['/documents/doc-1']}>
          <Routes>
            <Route path="/documents/:uuid" element={<FreshPart />} />
          </Routes>
        </MemoryRouter>,
        { wrapper: testUtils.Wrapper },
      )
      await screen.findByTitle('Feature mode')
      expect(screen.queryByLabelText('Connection string')).toBeNull()
      expect(window.__oversolved).toBeUndefined()
      expect(FakeBrowserSocket.instances).toHaveLength(0)
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })

  it('requires an explicit press, shows tab id and docId, clears on success and failure, and disconnects', async () => {
    const storageSet = vi.spyOn(Storage.prototype, 'setItem')
    try {
      renderPage()
      await openBridgePanel()
      const input = screen.getByLabelText('Connection string') as HTMLInputElement
      const connection = 'oversolved-agent://127.0.0.1:5123?token=top-secret-token'
      fireEvent.change(input, { target: { value: connection } })
      expect(FakeBrowserSocket.instances).toHaveLength(0)

      fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
      await waitFor(() => {
        expect(screen.getByText(/Connected:/)).toBeInTheDocument()
      })
      expect(screen.getByText('tab_1_abcd')).toBeInTheDocument()
      expect(screen.getByText('doc-1')).toBeInTheDocument()
      expect(input.value).toBe('')
      expect(FakeBrowserSocket.instances).toHaveLength(1)
      const socket = FakeBrowserSocket.instances[0]
      expect(socket.url).toBe('ws://127.0.0.1:5123/ws')
      expect(socket.url).not.toContain('top-secret-token')
      const auth = socket.sent.find(frame => frame.kind === 'auth')!
      expect(auth.token).toBe('top-secret-token')
      expect(socket.sent.some(frame => JSON.stringify(frame).includes('top-secret-token') && frame.kind !== 'auth')).toBe(false)

      fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
      await waitFor(() => {
        expect(screen.getByText('Disconnected')).toBeInTheDocument()
      })
      expect(socket.closed).toBe(true)
      expect(screen.queryByText(/Connected:/)).toBeNull()

      FakeBrowserSocket.mode = 'reject'
      fireEvent.change(input, { target: { value: 'oversolved-agent://127.0.0.1:5123?token=bad-token-do-not-echo' } })
      fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeInTheDocument()
      })
      expect(input.value).toBe('')
      expect(screen.getByRole('alert').textContent).not.toContain('bad-token-do-not-echo')
      expect(screen.getByText('Disconnected')).toBeInTheDocument()
      expect(storageSet).not.toHaveBeenCalled()
    } finally {
      storageSet.mockRestore()
    }
  })

  it('shows the presence state while an agent call runs, keeps a last-N list, and pins the activity kinds', async () => {
    renderPage()
    await openBridgePanel()
    const input = screen.getByLabelText('Connection string')
    fireEvent.change(input, { target: { value: 'oversolved-agent://127.0.0.1:5123?token=t' } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await screen.findByText(/Connected:/)
    const socket = FakeBrowserSocket.instances[0]
    const surface = window.__oversolved!

    let releaseIdle!: () => void
    const originalIdle = surface.idle
    surface.idle = () => new Promise<void>(resolve => { releaseIdle = resolve })
    await act(async () => {
      socket.serverSend({ kind: 'request', id: 'run-idle', method: 'idle', args: {} })
      await Promise.resolve()
    })
    await screen.findByText('Agent active')

    await act(async () => {
      releaseIdle()
      await Promise.resolve()
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(screen.getByText('Agent idle')).toBeInTheDocument()
    })
    expect(screen.getByText(/idle complete/)).toBeInTheDocument()
    surface.idle = originalIdle

    await act(async () => {
      socket.serverSend({ kind: 'request', id: 'run-inspect', method: 'inspect', args: {} })
      socket.serverSend({ kind: 'request', id: 'run-commands', method: 'commands', args: {} })
    })
    await waitFor(() => {
      const items = screen.getAllByRole('listitem').map(item => item.textContent ?? '')
      expect(items.some(text => text.includes('live_inspect complete'))).toBe(true)
      expect(items.some(text => text.includes('live_commands complete'))).toBe(true)
    })

    await act(async () => {
      socket.serverSend({
        kind: 'request',
        id: 'run-guard',
        method: 'guardedStep',
        args: {
          step: { mutation: { type: 'rename_feature', featureId: 'sk1', label: 'x' } },
          expectedDocHash: 'wrong-hash',
        },
      })
    })
    await waitFor(() => {
      const items = screen.getAllByRole('listitem').map(item => item.textContent ?? '')
      expect(items.some(text => text.includes('live_run refused') && text.includes('docHash mismatch'))).toBe(true)
    })

    await act(async () => {
      socket.serverSend({
        kind: 'event',
        name: 'activity',
        payload: { kind: 'refused', tool: 'live_run', tab: 'tab_1_abcd', error: 'guard: shared document' },
      })
    })
    await waitFor(() => {
      const items = screen.getAllByRole('listitem').map(item => item.textContent ?? '')
      expect(items.some(text => text.includes('live_run refused guard: shared document'))).toBe(true)
    })

    const originalInspect = surface.inspect
    surface.inspect = () => { throw new Error('surface exploded') }
    await act(async () => {
      socket.serverSend({ kind: 'request', id: 'run-error', method: 'inspect', args: {} })
    })
    await waitFor(() => {
      const items = screen.getAllByRole('listitem').map(item => item.textContent ?? '')
      expect(items.some(text => text.includes('live_inspect error') && text.includes('surface exploded'))).toBe(true)
    })
    surface.inspect = originalInspect
  })
})
