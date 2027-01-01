// The one fatal-failure surface. Every scope renders the same title pattern,
// detail, hint and action row; a load refusal adds the read-only raw body and
// its exact-bytes export, while a crash offers the recovered-document download.
// The scope decides the crash report's source, so a reader of the reports page
// can tell a refusal from an editor throw from a kernel trap.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import FailurePanel, { FailureDialog, KernelFailureDialog, failureTitle } from '@/components/shared/FailurePanel'
import { listCrashReports } from '@/recovery/crashReports'
import { useFatalFailureStore } from '@/stores/fatalFailureStore'
import { resetDbConnection } from '@/persistence/idb'
import { downloadBlob } from '@/utils/core/downloadBlob'
import type { DocLoadError } from '@/persistence/docSchema'

vi.mock('@/utils/core/downloadBlob', () => ({ downloadBlob: vi.fn() }))

const failure: DocLoadError = {
  docName: 'Bracket',
  field: 'features[0].extrude.distance',
  message: 'must be a finite number, got NaN',
  rawText: 'kind: part\nfeatures:\n  - id: ex1\n    kind: extrude\n',
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  resetDbConnection()
  useFatalFailureStore.getState().clear()
  vi.clearAllMocks()
})

describe('FailurePanel', () => {
  it('names a document refusal and keeps its bytes, field and exports', async () => {
    render(<FailurePanel scope="document" failure={failure} onClose={() => {}} onBack={() => {}} />)

    expect(screen.getByText('Could not open "Bracket"')).toBeInTheDocument()
    expect(screen.getByText(/features\[0\]\.extrude\.distance/)).toBeInTheDocument()
    expect(screen.getByText('The document was not changed.')).toBeInTheDocument()
    const text = screen.getByLabelText('Raw document text') as HTMLTextAreaElement
    expect(text.value).toBe(failure.rawText)
    expect(text.readOnly).toBe(true)
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Back to documents' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Export raw' }))
    expect(downloadBlob).toHaveBeenCalledTimes(1)
    const [blob, filename] = vi.mocked(downloadBlob).mock.calls[0]
    expect(filename).toBe('Bracket.raw.yaml')
    // jsdom's Blob has no text(); FileReader is the readback it supports.
    const bytes = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsText(blob)
    })
    expect(bytes).toBe(failure.rawText)

    await vi.waitFor(async () => {
      const reports = await listCrashReports()
      expect(reports[0]?.source).toBe('load')
      expect(reports[0]?.message).toContain('features[0].extrude.distance')
    })
  })

  it('offers Proceed as the primary action and says what it skips', () => {
    const onProceed = vi.fn()
    render(
      <FailurePanel
        scope="document"
        failure={failure}
        onClose={() => {}}
        onBack={() => {}}
        onProceed={onProceed}
        proceedHint="Proceeding skips 1 unreadable feature: local cut 1."
      />,
    )

    expect(screen.getByText('Proceeding skips 1 unreadable feature: local cut 1.')).toBeInTheDocument()
    const proceed = screen.getByRole('button', { name: 'Proceed' })
    const back = screen.getByRole('button', { name: 'Back to documents' })
    expect(proceed.className).toContain('btn-primary')
    expect(back.className).toContain('btn-secondary')
    fireEvent.click(proceed)
    expect(onProceed).toHaveBeenCalledTimes(1)
  })

  it('shows no Proceed button when no lenient open is offered', () => {
    render(<FailurePanel scope="document" failure={failure} onBack={() => {}} />)

    expect(screen.queryByRole('button', { name: 'Proceed' })).toBeNull()
  })

  it('shows no raw body when the store failed before any bytes were read', () => {
    render(<FailurePanel scope="document" detail="disk read failed" onBack={() => {}} />)

    expect(screen.getByText('The document could not be opened')).toBeInTheDocument()
    expect(screen.getByText('disk read failed')).toBeInTheDocument()
    expect(screen.queryByLabelText('Raw document text')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Export raw' })).toBeNull()
  })

  it('names the crashed editor, promises the journal and disables the download without one', () => {
    render(<FailurePanel scope="editor" subject="part editor" detail="render exploded" onReload={() => {}} />)

    expect(screen.getByText('The part editor hit an error')).toBeInTheDocument()
    expect(screen.getByText('render exploded')).toBeInTheDocument()
    expect(screen.getByText('A crash report was recorded locally.')).toBeInTheDocument()
    expect(screen.queryByText(/dev server swapped code/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Reload editor' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download document' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Back to documents' })).toBeNull()
  })

  it('explains a crash that followed a dev hot update', () => {
    const at = new Date(2026, 11, 13, 14, 3, 52).getTime()
    render(
      <FailurePanel
        scope="editor"
        subject="part editor"
        detail="Should have a queue. You are likely calling Hooks conditionally"
        onReload={() => {}}
        hotUpdate={{ at, paths: ['/src/picking/useFaceIdRegistration.ts', '/src/parts/Part3D.tsx'] }}
      />,
    )

    expect(screen.getByText(
      'The dev server swapped code under the open editor; reload the page. '
      + 'Changed at 14:03:52: /src/picking/useFaceIdRegistration.ts, /src/parts/Part3D.tsx.',
    )).toBeInTheDocument()
  })

  it('downloads the captured document and claims the journal only when one was written', () => {
    render(
      <FailurePanel
        scope="editor"
        subject="editor"
        detail="render exploded"
        onReload={() => {}}
        download={{ filename: 'Bracket.yaml', text: 'kind: part\n' }}
      />,
    )

    expect(screen.getByText(/written to the recovery journal/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Download document' }))
    expect(downloadBlob).toHaveBeenCalledTimes(1)
    const [blob, filename] = vi.mocked(downloadBlob).mock.calls[0]
    expect(filename).toBe('Bracket.yaml')
    expect(blob).toBeInstanceOf(Blob)
  })

  it('renders the viewport crash as a strip with a local reload and no download', () => {
    const reload = vi.fn()
    render(<FailurePanel scope="viewport" detail="useMarkColor is not defined" onReload={reload} />)

    expect(screen.getByText('The viewport hit an error')).toBeInTheDocument()
    expect(screen.getByText('useMarkColor is not defined')).toBeInTheDocument()
    expect(screen.getByText('A crash report was recorded locally.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Reload viewport' }))
    expect(reload).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Download document' })).toBeNull()
  })

  it('pins the title pattern by scope', () => {
    expect(failureTitle('document', undefined, failure)).toBe('Could not open "Bracket"')
    expect(failureTitle('document', undefined, null)).toBe('The document could not be opened')
    expect(failureTitle('editor', 'drawing editor')).toBe('The drawing editor hit an error')
    expect(failureTitle('editor')).toBe('The editor hit an error')
    expect(failureTitle('viewport')).toBe('The viewport hit an error')
  })
})

describe('FailureDialog', () => {
  it('puts the panel inside the standard dialog and seals it without a close action', () => {
    render(<FailureDialog scope="document" detail="bad document" onBack={() => {}} />)

    expect(screen.getByRole('alert')).toBeInTheDocument()
    const head = document.querySelector('.dialog-component-title')
    expect(head?.textContent).toBe('The document could not be opened')
    // The dialog's own X is the only close; a caller with nothing to return to
    // hides it, so the Back action is the one exit.
    expect(document.querySelector('.dialog-component-close-btn')).toBeNull()
  })

  it('closes through both the dialog X and the panel action when a caller offers a return', () => {
    const onClose = vi.fn()
    render(<FailureDialog scope="document" failure={failure} onClose={onClose} onBack={() => {}} />)

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.click(document.querySelector('.dialog-component-close-btn') as HTMLElement)
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})

describe('KernelFailureDialog', () => {
  it('shows nothing until the recovery layer reports a trap, then the editor scope', () => {
    const { container } = render(<KernelFailureDialog />)
    expect(container).toBeEmptyDOMElement()

    act(() => { useFatalFailureStore.getState().report('solver worker: uncaught trap') })

    expect(screen.getByText('The editor hit an error')).toBeInTheDocument()
    expect(screen.getByText('solver worker: uncaught trap')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reload editor' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download document' })).toBeInTheDocument()

    act(() => { useFatalFailureStore.getState().clear() })
    expect(container).toBeEmptyDOMElement()
  })
})
