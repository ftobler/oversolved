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

type Mode = 'register' | 'reject' | 'hang'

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
    if (FakeBrowserSocket.mode === 'hang') return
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
    const localSet = vi.spyOn(window.localStorage, 'setItem')
    const sessionSet = vi.spyOn(window.sessionStorage, 'setItem')
    try {
      renderPage()
      await openBridgePanel()
      expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument()
      expect(screen.getByText('Disconnected')).toBeInTheDocument()
      expect(FakeBrowserSocket.instances).toHaveLength(0)
      expect(localSet).not.toHaveBeenCalled()
      expect(sessionSet).not.toHaveBeenCalled()
    } finally {
      localSet.mockRestore()
      sessionSet.mockRestore()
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
    const localSet = vi.spyOn(window.localStorage, 'setItem')
    const sessionSet = vi.spyOn(window.sessionStorage, 'setItem')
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
        expect(screen.getByText(/closed before registration/)).toBeInTheDocument()
      })
      const errorMark = screen.getAllByRole('status')
        .find(element => element.classList.contains('status-message--error'))
      expect(errorMark).toBeDefined()
      expect(errorMark?.textContent).toContain('closed before registration')
      expect(errorMark?.textContent).not.toContain('bad-token-do-not-echo')
      expect(input.value).toBe('')
      expect(screen.getByText('Disconnected')).toBeInTheDocument()
      expect(localSet).not.toHaveBeenCalled()
      expect(sessionSet).not.toHaveBeenCalled()
    } finally {
      localSet.mockRestore()
      sessionSet.mockRestore()
    }
  })

  it('cancelling a connect while connecting clears the state without an error', async () => {
    FakeBrowserSocket.mode = 'hang'
    renderPage()
    await openBridgePanel()
    const input = screen.getByLabelText('Connection string')
    fireEvent.change(input, { target: { value: 'oversolved-agent://127.0.0.1:5123?token=t' } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await screen.findByText('Connecting...')
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    await waitFor(() => {
      expect(screen.getByText('Disconnected')).toBeInTheDocument()
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(screen.getByText('Disconnected')).toBeInTheDocument()
    expect(screen.queryByText(/closed before registration|disconnected/)).toBeNull()
    expect(document.querySelector('.status-message--error')).toBeNull()
  })

  it('shows one aggregated call activity and continuous presence for a two-step live_run', async () => {
    renderPage()
    await openBridgePanel()
    const input = screen.getByLabelText('Connection string')
    fireEvent.change(input, { target: { value: 'oversolved-agent://127.0.0.1:5123?token=t' } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await screen.findByText(/Connected:/)
    const socket = FakeBrowserSocket.instances[0]
    const surface = window.__oversolved!

    await act(async () => {
      socket.serverSend({
        kind: 'event',
        name: 'activity',
        payload: { kind: 'start', tool: 'live_run', tab: 'tab_1_abcd', steps: 2 },
      })
    })
    await screen.findByText('Agent active')
    const actionItems = (): string[] =>
      [...screen.getByLabelText('Agent actions').querySelectorAll('li')]
        .map(item => item.textContent ?? '')
    expect(actionItems()).toHaveLength(0)

    // Internal guard/settle requests carry call.internal and must not create
    // activity or flicker the presence state.
    await act(async () => {
      socket.serverSend({
        kind: 'request',
        id: 'internal-inspect',
        method: 'inspect',
        args: {},
        call: { id: 'call_1', tool: 'live_run', steps: 2, internal: true },
      })
    })
    expect(screen.getByText('Agent active')).toBeInTheDocument()
    expect(actionItems()).toHaveLength(0)

    const sessionNow = () => surface.inspect().session
    const sendGuarded = async (id: string, featureId: string, label: string): Promise<void> => {
      const current = sessionNow()
      await act(async () => {
        socket.serverSend({
          kind: 'request',
          id,
          method: 'guardedStep',
          args: {
            step: { mutation: { type: 'add_sketch', featureId, label } },
            expectedDocHash: current.docHash,
            expectedAuthoredHash: current.authoredHash,
          },
          call: { id: 'call_1', tool: 'live_run', steps: 2, internal: true },
        })
      })
      expect(screen.getByText('Agent active')).toBeInTheDocument()
      expect(actionItems()).toHaveLength(0)
    }
    await sendGuarded('g1', 'sk1', 'One')
    await sendGuarded('g2', 'sk2', 'Two')

    await act(async () => {
      socket.serverSend({
        kind: 'event',
        name: 'activity',
        payload: {
          kind: 'complete',
          tool: 'live_run',
          tab: 'tab_1_abcd',
          steps: 2,
          undoEntries: 2,
          afterHash: 'authored-hash-final',
        },
      })
    })
    await waitFor(() => {
      expect(screen.getByText('Agent idle')).toBeInTheDocument()
    })
    const items = actionItems()
    expect(items).toHaveLength(1)
    expect(items[0]).toContain('live_run complete')
    expect(items[0]).toContain('2 steps')
    expect(items[0]).toContain('undo 2')

    for (const kind of ['refused', 'error'] as const) {
      await act(async () => {
        socket.serverSend({
          kind: 'event',
          name: 'activity',
          payload: {
            kind,
            tool: 'live_run',
            tab: 'tab_1_abcd',
            steps: 2,
            error: kind === 'refused' ? 'guard: shared document' : 'tab disconnected',
          },
        })
      })
    }
    await waitFor(() => {
      const all = actionItems()
      expect(all.some(text => text.includes('live_run refused') && text.includes('guard: shared document'))).toBe(true)
      expect(all.some(text => text.includes('live_run error') && text.includes('tab disconnected'))).toBe(true)
    })
  })
})
