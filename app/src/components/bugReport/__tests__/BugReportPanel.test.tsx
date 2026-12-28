import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import BugReportPanel from '@/components/bugReport/BugReportPanel'
import { backendBundle } from '@/adapters/backend'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorModeStore } from '@/stores/editorModeStore'
import { useEditorState } from '@/hooks/useEditorState'
import { reportPick, useBugReportStore, type PickContext } from '@/stores/bugReportStore'
import { findReferences } from '@/utils/core/reportReferences'
import type { PartFeature } from '@/types/cad'
import okIcon from '@/assets/icons/dialog-ok.svg'
import discardIcon from '@/assets/icons/context-delete.svg'
import closeIcon from '@/assets/icons/dialog-cancel.svg'
import bugIcon from '@/assets/icons/bug-report.svg'
import { iconMaskSrc } from '@/components/shared/iconMask'

const FEATURES: PartFeature[] = [
  { id: 'sk1', kind: 'sketch', label: 'Sketch 1' },
  { id: 'ex1', kind: 'extrude', label: 'Extrude 1', extrude: { sketch: '$sk1', distance: 10 } },
]

const CTX: PickContext = {
  rollback: 2,
  barFeatureId: 'ex1',
  editingFeatureId: null,
  features: FEATURES,
  partLabels: {},
}

function sentReport(send: { mock: { calls: unknown[][] } }): Record<string, unknown> {
  return send.mock.calls[0][0] as Record<string, unknown>
}

function openEmpty() {
  useBugReportStore.getState().discard()
  useBugReportStore.getState().openReport([])
}

beforeEach(() => {
  vi.restoreAllMocks()
  openEmpty()
  usePartEditorStore.setState({
    features: FEATURES,
    doc: { version: 1, kind: 'part', features: FEATURES },
    undoStack: [],
    redoStack: [],
    partLabels: {},
  })
  useEditorState.setState({
    normalSelection: new Set<string>(),
    activePickField: null,
    modeStack: [],
    rollbackPosition: null,
    editingFeatureId: null,
  })
})

describe('BugReportPanel', () => {
  it('renders nothing when closed', () => {
    useBugReportStore.getState().close()
    render(<BugReportPanel canPick />)
    expect(screen.queryByText('Report a bug')).not.toBeInTheDocument()
  })

  // The whole point of the move off the modal dialog: the viewport keeps
  // receiving clicks while the report is open.
  it('is not modal and lets an outside click through', () => {
    const outside = vi.fn()
    const { container } = render(
      <div data-testid="outside" onClick={outside}>
        <BugReportPanel canPick />
      </div>,
    )
    expect(container.querySelector('.dialog-component-overlay')).toBeNull()
    fireEvent.click(screen.getByTestId('outside'))
    expect(outside).toHaveBeenCalledTimes(1)
  })

  // The part editor mounts this card in a pointer-events: none column. The
  // dialog shell does not opt back in, so its modal has to be portalled out of
  // that column or it is mouse-dead and its backdrop cannot stop the camera.
  it('portals its dialogs out of the pointer-events-none overlay column', () => {
    useBugReportStore.getState().setText({ title: 'Keep me' })
    const { container } = render(
      <div className="floating-right" style={{ pointerEvents: 'none' }}>
        <BugReportPanel canPick />
      </div>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))

    const dialog = document.querySelector('.dialog-component-overlay')
    expect(dialog).not.toBeNull()
    expect(container.contains(dialog)).toBe(false)
    expect(document.body.contains(dialog)).toBe(true)
  })

  it('refuses to submit without a title', async () => {
    const send = vi.spyOn(backendBundle.telemetry, 'send').mockResolvedValue()
    render(<BugReportPanel canPick />)
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(await screen.findByText('Title is required')).toBeInTheDocument()
    expect(send).not.toHaveBeenCalled()
  })

  it('sends the named selection sets, attachments and rollback bar', async () => {
    const send = vi.spyOn(backendBundle.telemetry, 'send').mockResolvedValue()
    useBugReportStore.getState().openReport(['edge-1'], CTX)
    useBugReportStore.getState().setText({ title: 'It broke', description: 'while extruding' })
    useEditorState.setState({ rollbackPosition: 3 })

    render(<BugReportPanel canPick />)
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(sentReport(send)).toMatchObject({
      title: 'It broke',
      description: 'while extruding',
      doc: { version: 1, kind: 'part' },
      rollback: 3,
      selectionSets: [{
        name: 'selection',
        picks: [{ query: 'edge-1', rollback: 2, barFeatureId: 'ex1' }],
      }],
    })
  })

  it('sends the context from opening the panel, also when the editor closed since', async () => {
    const send = vi.spyOn(backendBundle.telemetry, 'send').mockResolvedValue()
    useEditorModeStore.setState({ activeEditor: 'part' })
    useEditorState.setState({ editingFeatureId: 'sk1' })
    useBugReportStore.getState().openReport([])
    useBugReportStore.getState().setText({ title: 'No picks' })
    render(<BugReportPanel canPick />)
    act(() => { useEditorState.setState({ editingFeatureId: null }) })
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(sentReport(send)).toMatchObject({
      selectionSets: [],
      context: { editing: { id: 'sk1', label: "sketch 'Sketch 1'" }, tool: null },
    })
    useEditorModeStore.setState({ activeEditor: null })
  })

  it('omits attachments the user unchecks but keeps the selection sets', async () => {
    const send = vi.spyOn(backendBundle.telemetry, 'send').mockResolvedValue()
    useBugReportStore.getState().setText({ title: 'No payload' })
    useBugReportStore.getState().addSet()

    render(<BugReportPanel canPick />)
    fireEvent.click(screen.getByLabelText(/Document/))
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    const report = sentReport(send)
    expect(report).not.toHaveProperty('doc')
    // The edit history is off by default, so unchecking the document leaves it
    // off without a second click.
    expect(report).not.toHaveProperty('history')
    expect(report.selectionSets).toHaveLength(1)
  })

  it('omits the edit history when the user unchecks it again', async () => {
    const send = vi.spyOn(backendBundle.telemetry, 'send').mockResolvedValue()
    useBugReportStore.getState().setText({ title: 'No history' })
    useBugReportStore.getState().setAttachments({ history: true })

    render(<BugReportPanel canPick />)
    const historyBox = screen.getByLabelText(/Edit history/) as HTMLInputElement
    expect(historyBox.checked).toBe(true)
    fireEvent.click(historyBox)
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(sentReport(send)).not.toHaveProperty('history')
  })

  it('starts with the edit history attachment unticked', () => {
    render(<BugReportPanel canPick />)
    expect((screen.getByLabelText(/Edit history/) as HTMLInputElement).checked).toBe(false)
    expect((screen.getByLabelText(/Document/) as HTMLInputElement).checked).toBe(true)
  })

  it('sends the last N history entries with their labels when history is checked', async () => {
    const send = vi.spyOn(backendBundle.telemetry, 'send').mockResolvedValue()
    const undoStack = Array.from({ length: 7 }, (_, i) => ({
      doc: null,
      mutation: { type: 'set_rollback', position: i },
    }))
    usePartEditorStore.setState({ undoStack: undoStack as never })
    useBugReportStore.getState().setText({ title: 'With history' })
    useBugReportStore.getState().setAttachments({ history: true, historyCount: 3 })

    render(<BugReportPanel canPick />)
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    const history = sentReport(send).history as { mutation: { position: number }; label: string }[]
    expect(history).toHaveLength(3)
    expect(history.map(entry => entry.mutation.position)).toEqual([4, 5, 6])
    expect(history.every(entry => typeof entry.label === 'string' && entry.label.length > 0)).toBe(true)
  })

  it('reports a failed submit and keeps the panel open', async () => {
    vi.spyOn(backendBundle.telemetry, 'send').mockRejectedValue(new Error('offline'))
    useBugReportStore.getState().setText({ title: 'Will fail' })
    render(<BugReportPanel canPick />)
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))

    expect(await screen.findByText(/Failed to submit/)).toBeInTheDocument()
    expect(screen.getByText('Report a bug')).toBeInTheDocument()
    expect(useBugReportStore.getState().open).toBe(true)
  })

  it('clears the draft after a successful submit so it cannot be re-sent', async () => {
    vi.spyOn(backendBundle.telemetry, 'send').mockResolvedValue()
    useBugReportStore.getState().setText({ title: 'One shot' })
    render(<BugReportPanel canPick />)
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))

    await waitFor(() => expect(useBugReportStore.getState().open).toBe(false))
    expect(useBugReportStore.getState().title).toBe('')
    expect(screen.getByText('Bug report submitted successfully!')).toBeInTheDocument()
  })

  it('inserts a reference at the caret', () => {
    useBugReportStore.getState().addSet()
    const id = useBugReportStore.getState().sets[0].id
    useBugReportStore.getState().renameSet(id, 'before')
    useBugReportStore.getState().setText({ description: 'see  here' })

    render(<BugReportPanel canPick />)
    const textarea = screen.getByPlaceholderText('Description (what went wrong?)') as HTMLTextAreaElement
    textarea.setSelectionRange(4, 4)
    fireEvent.focus(textarea)
    fireEvent.click(screen.getByTitle('Insert reference'))

    expect(useBugReportStore.getState().description).toBe('see #before here')
  })

  it('appends a reference when the textarea was never focused', () => {
    useBugReportStore.getState().addSet()
    useBugReportStore.getState().setText({ description: 'see here' })

    render(<BugReportPanel canPick />)
    fireEvent.click(screen.getByTitle('Insert reference'))

    // The appended token must parse, not merely read right: a `#` glued to the
    // trailing word is rejected by the token rule, so a space separates them.
    expect(findReferences(useBugReportStore.getState().description)).toEqual(['set1'])
  })

  // A name may be free text now, so the `#` button writes the bracketed form
  // for anything the short token cannot carry.
  it('inserts the bracketed reference for a free-text name', () => {
    useBugReportStore.getState().addSet()
    const id = useBugReportStore.getState().sets[0].id
    useBugReportStore.getState().renameSet(id, 'set 1')
    useBugReportStore.getState().setText({ description: 'see here' })

    render(<BugReportPanel canPick />)
    fireEvent.click(screen.getByTitle('Insert reference'))

    expect(useBugReportStore.getState().description).toBe('see here #[set 1]')
    expect(findReferences(useBugReportStore.getState().description)).toEqual(['set 1'])
  })

  it('accepts a free-text set name without a refusal', () => {
    useBugReportStore.getState().addSet()
    render(<BugReportPanel canPick />)
    const name = screen.getByLabelText('Selection set name')
    fireEvent.focus(name)
    fireEvent.change(name, { target: { value: 'set 1' } })
    fireEvent.blur(name)

    expect(screen.queryByText(/Value refused/)).not.toBeInTheDocument()
    expect(useBugReportStore.getState().sets[0].name).toBe('set 1')
  })

  it('warns about a free-text token that names no set', () => {
    useBugReportStore.getState().setText({ description: 'see #[set 1]' })
    render(<BugReportPanel canPick />)
    expect(screen.getByText('#[set 1] names no selection set')).toBeInTheDocument()
  })

  it('warns about a token that names no set', () => {
    useBugReportStore.getState().setText({ description: 'see #missing' })
    render(<BugReportPanel canPick />)
    expect(screen.getByText('#missing names no selection set')).toBeInTheDocument()
  })

  it('turns a reference into a warning when its set is removed, without asking', () => {
    useBugReportStore.getState().addSet()
    useBugReportStore.getState().setText({ description: 'see #set1' })
    render(<BugReportPanel canPick />)
    fireEvent.click(screen.getByTitle('Remove selection set'))

    expect(useBugReportStore.getState().sets).toEqual([])
    expect(screen.getByText('#set1 names no selection set')).toBeInTheDocument()
  })

  it('refuses a duplicate set name on the field itself, keeping the typed text', () => {
    useBugReportStore.getState().addSet()
    useBugReportStore.getState().addSet()
    render(<BugReportPanel canPick />)
    const names = screen.getAllByLabelText('Selection set name')
    fireEvent.change(names[1], { target: { value: 'set1' } })
    fireEvent.blur(names[1])

    expect(names[1]).toHaveAttribute('aria-invalid', 'true')
    expect(names[1].title).toBe('Value refused: name already used')
    expect(names[1]).toHaveAttribute('aria-description', 'Value refused: name already used')
    expect((names[1] as HTMLInputElement).value).toBe('set1')
    expect(screen.queryByRole('status')).toBeNull()
    expect(useBugReportStore.getState().sets[1].name).toBe('set2')
  })

  it('reverts a refused set name to the stored one on Escape and on an empty blur', () => {
    useBugReportStore.getState().addSet()
    useBugReportStore.getState().addSet()
    render(<BugReportPanel canPick />)
    const name = screen.getAllByLabelText('Selection set name')[1] as HTMLInputElement

    fireEvent.focus(name)
    fireEvent.change(name, { target: { value: 'set1' } })
    fireEvent.blur(name)
    expect(name.value).toBe('set1')
    expect(name).toHaveAttribute('aria-invalid', 'true')
    fireEvent.keyDown(name, { key: 'Escape' })
    expect(name.value).toBe('set2')
    expect(name).toHaveAttribute('aria-invalid', 'false')
    expect(name).not.toHaveAttribute('title')

    fireEvent.focus(name)
    fireEvent.change(name, { target: { value: '' } })
    fireEvent.blur(name)
    expect(name.value).toBe('set2')
    expect(useBugReportStore.getState().sets[1].name).toBe('set2')
  })

  it('reverts a valid set name draft on Escape without renaming', () => {
    useBugReportStore.getState().addSet()
    render(<BugReportPanel canPick />)
    const name = screen.getByLabelText('Selection set name') as HTMLInputElement
    fireEvent.focus(name)
    fireEvent.change(name, { target: { value: 'renamed' } })
    fireEvent.keyDown(name, { key: 'Escape' })
    expect(name.value).toBe('set1')
    expect(useBugReportStore.getState().sets[0].name).toBe('set1')
  })

  it('drops a refused set name draft when the stored name changes externally', () => {
    useBugReportStore.getState().addSet()
    useBugReportStore.getState().addSet()
    const secondId = useBugReportStore.getState().sets[1].id
    render(<BugReportPanel canPick />)
    const name = screen.getAllByLabelText('Selection set name')[1] as HTMLInputElement
    fireEvent.change(name, { target: { value: 'set1' } })
    fireEvent.blur(name)
    expect(name).toHaveAttribute('aria-invalid', 'true')

    act(() => { useBugReportStore.getState().renameSet(secondId, 'external') })
    expect(name.value).toBe('external')
    expect(name).toHaveAttribute('aria-invalid', 'false')
    expect(name).not.toHaveAttribute('title')
  })

  it('disables picking outside the part editor with a note', () => {
    useBugReportStore.getState().addSet()
    render(<BugReportPanel canPick={false} />)
    expect(screen.getByText('Open a part to pick')).toBeInTheDocument()
    fireEvent.click(document.querySelector('.feature-pick-chip')!)
    expect(useEditorState.getState().activePickField).toBeNull()
  })

  it('disarms the pick field when the panel is closed while armed', () => {
    useBugReportStore.getState().addSet()
    const id = useBugReportStore.getState().sets[0].id
    render(<BugReportPanel canPick />)
    fireEvent.click(document.querySelector('.feature-pick-chip')!)
    expect(useEditorState.getState().activePickField?.featureId).toBe(`bug-report:${id}`)

    fireEvent.click(screen.getByLabelText('Close report'))
    expect(useEditorState.getState().activePickField).toBeNull()
  })

  it('disarms the pick field when the armed set is removed', () => {
    useBugReportStore.getState().addSet()
    const id = useBugReportStore.getState().sets[0].id
    render(<BugReportPanel canPick />)
    fireEvent.click(document.querySelector('.feature-pick-chip')!)
    expect(useEditorState.getState().activePickField?.featureId).toBe(`bug-report:${id}`)

    fireEvent.click(screen.getByTitle('Remove selection set'))
    expect(useEditorState.getState().activePickField).toBeNull()
  })

  it('dims a pick made at another rollback position and names where it came from', () => {
    useBugReportStore.getState().addSet()
    const id = useBugReportStore.getState().sets[0].id
    useBugReportStore.getState().addPick(id, reportPick('@body_ex1', { ...CTX, rollback: 5, barFeatureId: 'ex1' }))
    useEditorState.setState({ rollbackPosition: 3 })

    render(<BugReportPanel canPick />)
    const item = document.querySelector('.feature-pick-chip-item')!
    expect(item.classList.contains('inactive')).toBe(true)
    expect(item.getAttribute('title')).toMatch(/picked after ex1/i)
  })

  it('asks before discarding a non-empty draft and keeps it when refused', () => {
    useBugReportStore.getState().setText({ title: 'Keep me' })
    render(<BugReportPanel canPick />)
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(screen.getByText('Discard bug report')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Keep editing'))
    expect(useBugReportStore.getState().title).toBe('Keep me')
    expect(useBugReportStore.getState().open).toBe(true)
  })
})

describe('BugReportPanel header', () => {
  it('draws the shared card header with the tinted bug icon, not a font glyph', () => {
    const { container } = render(<BugReportPanel canPick />)

    const header = container.querySelector('.card-header') as HTMLElement
    expect(header).not.toBeNull()
    const image = header.querySelector('.icon') as HTMLElement
    expect(image.classList.contains('feature-icon')).toBe(true)
    expect(iconMaskSrc(image)).toBe(bugIcon)
    expect(header.querySelector('.card-header-title')!.textContent).toBe('Report a bug')
    // The card used to show the Material Icons `bug_report` glyph here.
    expect(container.querySelector('.material-icons-outlined')).toBeNull()
    expect(container.querySelector('.bug-report-panel-header')).toBeNull()
  })

  it('puts green tick, red bin and neutral cross in the header in that order', () => {
    render(<BugReportPanel canPick />)

    const header = document.querySelector('.card-header') as HTMLElement
    const buttons = Array.from(header.querySelectorAll('button'))
    expect(buttons.map(button => button.getAttribute('title'))).toEqual(['Submit', 'Discard', 'Close'])
    expect(buttons.map(button => button.className)).toEqual([
      'feature-ok-btn',
      'feature-cancel-btn',
      'feature-neutral-btn',
    ])
    expect(buttons.map(button => iconMaskSrc(button.querySelector('.icon')))).toEqual([
      okIcon,
      discardIcon,
      closeIcon,
    ])
    // The close button keeps the report-specific name for the whole card.
    expect(screen.getByRole('button', { name: 'Close report' })).toBe(buttons[2])
  })

  it('turns Submit into a disabled "Submitting..." while the report is in flight', async () => {
    let finishSend: () => void = () => {}
    vi.spyOn(backendBundle.telemetry, 'send').mockReturnValue(new Promise<void>(resolve => {
      finishSend = resolve
    }))
    useBugReportStore.getState().setText({ title: 'Slow report' })

    render(<BugReportPanel canPick />)
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))

    const busy = await screen.findByRole('button', { name: 'Submitting...' })
    expect(busy).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Close report' })).toBeDisabled()

    finishSend()
    await waitFor(() => expect(useBugReportStore.getState().open).toBe(false))
  })
})
