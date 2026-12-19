import { describe, it, expect, beforeEach } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { ToastProvider } from '@/contexts/ToastContext'
import { resetDbConnection } from '@/persistence/idb'
import { resetPreviewDbConnection } from '@/persistence/previewStore'
import { getWorkspaceStore } from '@/workspace/store'
import { resetKernelReady, markSolverStarted, markAnchorStarted } from '@/kernel/worker/kernelReady'
import { resetOccLoadProgress } from '@/kernel/occ/loadProgress'
import App from '@/App'

// Boot smoke test: the whole app, from the route table down, with nothing
// mocked but the router's history.
//
// It exists because every other suite mounts a page directly, so no test would
// notice the app failing to come up -- an unresolvable import in the provider
// stack, a route that no longer exists, or a page that needs a context nobody
// provides any more. Landing on /workspaces and seeing a stored workspace proves
// the browser-only path end to end: boot -> route -> IndexedDB -> rendered tile,
// with no network anywhere.
describe('app boot', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory()
    resetDbConnection()
    resetPreviewDbConnection()
    localStorage.clear()
    resetKernelReady()
    resetOccLoadProgress()
  })

  // StrictMode, like main.tsx: it double-invokes effects and setState updaters,
  // so a load effect that is not idempotent shows up here rather than in the
  // browser.
  function boot(path: string) {
    return render(
      <StrictMode>
        <ToastProvider>
          <MemoryRouter initialEntries={[path]}>
            <App />
          </MemoryRouter>
        </ToastProvider>
      </StrictMode>,
    )
  }

  it('lands on the workspace library and lists what IndexedDB holds', async () => {
    await getWorkspaceStore().create('Bracket', { docKind: 'part' })

    boot('/workspaces')

    await waitFor(() => expect(screen.getByText('Bracket')).toBeInTheDocument())
  })

  it('redirects the root path to the workspace library', async () => {
    boot('/')
    await waitFor(() => expect(screen.getByText('No workspaces yet.')).toBeInTheDocument())
  })

  it('opens the docs shell on its first reference page', async () => {
    boot('/docs')
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Registry', level: 1 })).toBeInTheDocument())
  })

  // Third-party notices have to be reachable from the running app, not only
  // from the repository, because serving the app is what distributes the
  // dependencies they cover.
  it('offers the licenses page from the docs sidebar', async () => {
    boot('/docs')
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Licenses' })).toBeInTheDocument())
  })

  // The area answered to /help before the rename. A bookmark or a link in a
  // shipped build must still arrive somewhere rather than at a blank route.
  it('redirects the old help paths to docs', async () => {
    boot('/help')
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Registry', level: 1 })).toBeInTheDocument())
  })

  it('redirects a deep help link to the same docs page', async () => {
    boot('/help/registry')
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Registry', level: 1 })).toBeInTheDocument())
  })

  it('renders the expressions reference page at its route', async () => {
    boot('/docs/expressions')
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Expressions', level: 1 })).toBeInTheDocument())
    expect(screen.getByRole('link', { name: 'Expressions' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Variables' })).toBeNull()
  })

  it('redirects the old variables docs path to expressions', async () => {
    boot('/docs/variables')
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Expressions', level: 1 })).toBeInTheDocument())
  })
  it('shows the splash and defers the workspace tile when the kernel is warming', async () => {
    await getWorkspaceStore().create('Bracket', { docKind: 'part' })
    markSolverStarted()
    markAnchorStarted()

    boot('/workspaces')

    expect(screen.getByTestId('splash-screen')).toBeInTheDocument()
    expect(screen.queryByText('Bracket')).not.toBeInTheDocument()
  })

})
