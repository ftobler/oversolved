// The editor error boundary: a child that throws on render flushes the
// session's shadow copy synchronously (asserted through fake-indexeddb),
// records a crash report, and shows the recovery screen with its two exits.
// The effect-registered case pins the ordering the flush relies on: the
// boundary's catch runs before the failed subtree's passive cleanups, so the
// handle is still registered when it is asked to flush.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRef, useEffect, type ReactNode } from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import EditorErrorBoundary from '@/components/misc/EditorErrorBoundary'
import { noteHotUpdate, resetHotUpdates } from '@/recovery/hotUpdates'
import {
  attachAutosave,
  registerRecoveryEditor,
  resetRecoveryEditor,
  type AutosaveHandle,
} from '@/recovery/autosave'
import { readRecoveryJournal } from '@/recovery/journal'
import { listCrashReports } from '@/recovery/crashReports'
import { createDocSession, type DocSession } from '@/session/DocSession'
import { createFakeSolveScheduler } from '@/session/__tests__/fakeSolveScheduler'
import { CommandJournal, journalSink } from '@/drive/journal'
import { docHashOf } from '@/drive/docHash'
import { makeDoc, makeSketch } from '@/utils/core/testFixture'
import { resetDbConnection } from '@/persistence/idb'
import type { PartDoc, SketchData } from '@/types/cad'

vi.mock('@/utils/core/downloadBlob', () => ({ downloadBlob: vi.fn() }))

import { downloadBlob } from '@/utils/core/downloadBlob'

function freshDb(): void {
  globalThis.indexedDB = new IDBFactory()
  resetDbConnection()
}

beforeEach(() => {
  freshDb()
  resetRecoveryEditor()
  resetHotUpdates()
  vi.clearAllMocks()
  // React reports a caught render error to console.error; the suite is not the
  // place to re-print it.
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  restoreLocation()
  resetRecoveryEditor()
  resetHotUpdates()
  vi.restoreAllMocks()
})

// jsdom makes Location.reload non-configurable, so it cannot be spied on: the
// whole location object is swapped for one whose reload is a spy. The app only
// ever calls reload here, so nothing else reads location.
let stubbedLocation: Location | null = null

function stubPageReload(): ReturnType<typeof vi.fn> {
  const reload = vi.fn()
  if (stubbedLocation === null) stubbedLocation = window.location
  Object.defineProperty(window, 'location', { configurable: true, value: { ...stubbedLocation, reload } })
  return reload
}

function restoreLocation(): void {
  if (stubbedLocation === null) return
  Object.defineProperty(window, 'location', { configurable: true, value: stubbedLocation })
  stubbedLocation = null
}

function Boom(): ReactNode {
  throw new Error('render exploded')
}

// A child that renders until a flag flips, so the surrounding effects (the
// registry registration among them) have mounted before the throw.
function MaybeBoom({ boom }: { boom: boolean }): ReactNode {
  if (boom) throw new Error('render exploded later')
  return <p>alive</p>
}

interface Harness {
  session: DocSession
  cell: { current: PartDoc | null }
  handle: AutosaveHandle
}

function makeEditor(): Harness {
  const cell: { current: PartDoc | null } = { current: makeDoc(makeSketch('sk1')) }
  const solveResults: { current: Record<string, SketchData> } = { current: {} }
  const journal = new CommandJournal()
  const session = createDocSession({
    cloneDoc: source => structuredClone(source),
    doc: { get: () => cell.current, set: next => { cell.current = next } },
    solve: createFakeSolveScheduler<PartDoc>(),
    solveResults: { get: () => solveResults.current, set: next => { solveResults.current = next } },
    editorFacts: () => ({ editingFeatureId: null, rollbackPosition: null }),
    dirtyFacts: () => ({ dirty: false, saves: 0, savedHash: null }),
    docId: 'doc-1',
    journal: journalSink(journal),
  })
  const handle = attachAutosave({
    session,
    docId: 'doc-1',
    workspace: 'ws-1',
    getRepro: () => journal.repro(),
    getName: () => 'Bracket',
  })
  session.execute({ type: 'add_extrude', featureId: 'ex1', label: 'ex1', sketchQuery: '$sk1', distance: 5 })
  return { session, cell, handle }
}

// The registration pattern the page uses: an effect owns the registry slot,
// and its cleanup unregisters when the subtree unmounts.
function RegisteredEditor({ handle, children }: { handle: AutosaveHandle; children: ReactNode }) {
  useEffect(() => {
    registerRecoveryEditor(handle)
    return () => {
      registerRecoveryEditor(null)
      handle.dispose()
    }
  }, [handle])
  return <>{children}</>
}

describe('EditorErrorBoundary', () => {
  it('flushes the journal from the session and renders the recovery screen', async () => {
    const { cell, handle } = makeEditor()
    registerRecoveryEditor(handle)

    render(
      <EditorErrorBoundary scope="editor" subject="editor">
        <Boom />
      </EditorErrorBoundary>,
    )

    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByText('The editor hit an error')).toBeInTheDocument()
    expect(screen.getByText('render exploded')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reload editor' })).toBeInTheDocument()
    // With a live session the screen promises the journal; the download button
    // is the evidence a snapshot was captured.
    expect(screen.getByText(/written to the recovery journal/)).toBeInTheDocument()

    // The flush read the live doc straight from the session and wrote it.
    await vi.waitFor(async () => {
      const record = await readRecoveryJournal('doc-1')
      expect(record?.docHash).toBe(docHashOf(cell.current))
    })
    // The catch also landed a crash report with the message.
    await vi.waitFor(async () => {
      const reports = await listCrashReports()
      expect(reports[0]?.message).toBe('render exploded')
      expect(reports[0]?.source).toBe('boundary')
    })
    handle.dispose()
  })

  it('flushes before the failed subtree effect cleanup runs', async () => {
    const { cell, handle } = makeEditor()
    const tree = (boom: boolean) => (
      <EditorErrorBoundary scope="editor" subject="editor">
        <RegisteredEditor handle={handle}>
          <MaybeBoom boom={boom} />
        </RegisteredEditor>
      </EditorErrorBoundary>
    )
    const view = render(tree(false))
    // The registration effect has run by now; the next render throws.
    view.rerender(tree(true))

    // The effect-registered handle must still have been reachable when the
    // boundary caught: the record holds the doc that was live at the throw.
    await vi.waitFor(async () => {
      const record = await readRecoveryJournal('doc-1')
      expect(record?.docHash).toBe(docHashOf(cell.current))
    })
  })

  it('downloads the captured document and disables the button with no editor', async () => {
    const { handle } = makeEditor()
    registerRecoveryEditor(handle)
    const first = render(
      <EditorErrorBoundary scope="editor" subject="editor">
        <Boom />
      </EditorErrorBoundary>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Download document' }))
    expect(downloadBlob).toHaveBeenCalledTimes(1)
    const [blob, filename] = vi.mocked(downloadBlob).mock.calls[0]
    expect(filename).toBe('Bracket.yaml')
    // jsdom's Blob has no text(); FileReader is the readback it supports.
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsText(blob)
    })
    expect(text).toContain('sk1')
    handle.dispose()

    first.unmount()
    resetRecoveryEditor()
    render(
      <EditorErrorBoundary scope="editor" subject="editor">
        <Boom />
      </EditorErrorBoundary>,
    )
    expect(screen.getByRole('button', { name: 'Download document' })).toBeDisabled()
    // No session was captured, so the screen must not claim a journal write
    // that never happened.
    expect(screen.queryByText(/recovery journal and are offered/)).toBeNull()
    expect(screen.getByText('A crash report was recorded locally.')).toBeInTheDocument()
  })

  it('renders children untouched while nothing throws', () => {
    render(
      <EditorErrorBoundary scope="viewport">
        <p>healthy editor</p>
      </EditorErrorBoundary>,
    )
    expect(screen.getByText('healthy editor')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('reports a viewport crash under its own source and reloads only its subtree', async () => {
    // A module flag, not a render count: React 19 retries a failed concurrent
    // render synchronously, so the first attempt is not the only one.
    let shouldThrow = true
    function FlakyViewport(): ReactNode {
      if (shouldThrow) throw new Error('viewport exploded')
      return <p>viewport alive</p>
    }
    render(
      <>
        <EditorErrorBoundary scope="viewport">
          <FlakyViewport />
        </EditorErrorBoundary>
        <button type="button">outside the viewport</button>
      </>,
    )

    expect(screen.getByText('The viewport hit an error')).toBeInTheDocument()
    expect(screen.getByText('viewport exploded')).toBeInTheDocument()
    // The repaired subtree is what the local reload mounts.
    shouldThrow = false
    fireEvent.click(screen.getByRole('button', { name: 'Reload viewport' }))

    // The subtree remounted; the sibling outside the boundary never left.
    expect(screen.getByText('viewport alive')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'outside the viewport' })).toBeInTheDocument()
    await waitFor(async () => {
      const reports = await listCrashReports()
      expect(reports[0]?.source).toBe('viewport')
      expect(reports[0]?.message).toBe('viewport exploded')
    })
  })

  it('tells a crash after a dev hot update apart in the dialog', async () => {
    const pageReload = stubPageReload()
    // The update must land after the boundary mounted: only then was live code
    // swapped under a mounted tree.
    const tree = (boom: boolean) => (
      <EditorErrorBoundary scope="editor" subject="part editor">
        <MaybeBoom boom={boom} />
      </EditorErrorBoundary>
    )
    const view = render(tree(false))

    // What the dev server sends, through the same recorder its install uses.
    noteHotUpdate({ updates: [{ path: '/src/picking/useFaceIdRegistration.ts?t=1' }] }, Date.now())
    view.rerender(tree(true))

    expect(screen.getByText('The part editor hit an error')).toBeInTheDocument()
    expect(screen.getByText(/dev server swapped code under the open editor/)).toBeInTheDocument()
    expect(screen.getByText(/\/src\/picking\/useFaceIdRegistration\.ts/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Reload editor' }))
    expect(pageReload).toHaveBeenCalledTimes(1)

    await waitFor(async () => {
      const reports = await listCrashReports()
      expect(reports[0]?.message).toBe('render exploded later')
      expect(reports[0]?.stack).toContain('After a dev code update')
      expect(reports[0]?.stack).toContain('/src/picking/useFaceIdRegistration.ts')
    })
  })

  it('reloads the page from a dev-tagged viewport crash instead of remounting', () => {
    const pageReload = stubPageReload()
    const tree = (boom: boolean) => (
      <EditorErrorBoundary scope="viewport">
        <MaybeBoom boom={boom} />
      </EditorErrorBoundary>
    )
    const view = render(tree(false))
    noteHotUpdate({ updates: [{ path: '/src/parts/Part3D.tsx' }] }, Date.now())
    view.rerender(tree(true))

    expect(screen.getByText('render exploded later')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reload viewport' }))

    // The page is the exit: a local remount would re-enter the tree the swap
    // tore, so the crashed subtree is still what is on screen.
    expect(pageReload).toHaveBeenCalledTimes(1)
    expect(screen.getByText('render exploded later')).toBeInTheDocument()
  })

  it('keeps the plain text and the local remount without a hot update', () => {
    const pageReload = stubPageReload()
    // A module flag, not a render count: React 19 retries a failed concurrent
    // render synchronously, so the first attempt is not the only one.
    let boom = true
    function FlakyViewport(): ReactNode {
      if (boom) throw new Error('viewport exploded')
      return <p>viewport alive</p>
    }
    render(
      <EditorErrorBoundary scope="viewport">
        <FlakyViewport />
      </EditorErrorBoundary>,
    )

    expect(screen.queryByText(/dev server swapped code/)).toBeNull()
    boom = false
    fireEvent.click(screen.getByRole('button', { name: 'Reload viewport' }))

    // The subtree remounts in place: with no hot update to blame there is no
    // torn tree to re-enter, so the page and its document state stay.
    expect(screen.getByText('viewport alive')).toBeInTheDocument()
    expect(pageReload).not.toHaveBeenCalled()
  })

  it('does not tag a crash with an update that landed before the mount', () => {
    // Code swapped before the boundary mounted was mounted fresh; only a later
    // swap leaves a live tree one update from the hook-list throw.
    noteHotUpdate({ updates: [{ path: '/src/parts/Part3D.tsx' }] }, Date.now())
    render(
      <EditorErrorBoundary scope="editor" subject="part editor">
        <Boom />
      </EditorErrorBoundary>,
    )

    expect(screen.getByText('The part editor hit an error')).toBeInTheDocument()
    expect(screen.queryByText(/dev server swapped code/)).toBeNull()
  })

  it('keeps one dialog and one enabled button when a catch arrives while it is open', async () => {
    // Unique messages: the crash report store folds an identical signature
    // recorded again inside its dedupe window, and this test needs both.
    function FirstCascade(): ReactNode {
      throw new Error('first cascade error')
    }
    const { handle } = makeEditor()
    registerRecoveryEditor(handle)
    const boundary = createRef<EditorErrorBoundary>()
    render(
      <EditorErrorBoundary ref={boundary} scope="editor" subject="editor">
        <FirstCascade />
      </EditorErrorBoundary>,
    )
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByText('first cascade error')).toBeInTheDocument()

    // A second catch delivered exactly as React delivers one: the derived state
    // first, then the catch hook. The dialog must not be replaced by it.
    const second = new Error('second cascade error')
    const derived = EditorErrorBoundary.getDerivedStateFromError(second)
    act(() => {
      boundary.current!.setState(previous => ({ ...previous, ...derived }))
      boundary.current!.componentDidCatch(second, { componentStack: '\n  at Cascade' })
    })

    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByText('first cascade error')).toBeInTheDocument()
    expect(screen.queryByText('second cascade error')).toBeNull()
    expect(screen.getByRole('button', { name: 'Reload editor' })).toBeEnabled()
    // The document captured at the first catch is still the one on offer.
    expect(screen.getByRole('button', { name: 'Download document' })).toBeEnabled()

    // The later error is not lost: it is its own report record.
    await waitFor(async () => {
      const reports = await listCrashReports()
      const messages = reports.map(report => report.message)
      expect(messages).toContain('first cascade error')
      expect(messages).toContain('second cascade error')
      expect(reports.find(report => report.message === 'second cascade error')?.stack)
        .toContain('second cascade error')
    })
    handle.dispose()
  })
})
