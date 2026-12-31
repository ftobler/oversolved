import { DOCUMENT_KIND_ICONS } from '@/utils/documentKindIcons'
import { iconMaskSrc } from '@/components/shared/iconMask'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter, MemoryRouter, Route, Routes, useParams } from 'react-router-dom'
import { freshLocalDb, seedStore } from './workspacesHarness'
import Workspaces from '@/pages/Workspaces'

// The drawing seed is the Rust engine's in the app; this suite is about the
// route a create lands on, so a drawing body that parses is enough.
vi.mock('@/drawing/newDocument', () => ({ newDrawingText: async () => 'kind: drawing\n' }))

// The create dialog carries the kind on the entry now, not in the body: a
// workspace is the unit, and its cover entry's `docKind` is what the editor
// route interprets. An assembly is still a create of its own kind, so the part
// default is not written behind it.

beforeEach(() => {
  freshLocalDb()
})

afterEach(() => {
  // no timers are faked here; the create dialog has none
})

function wrap() {
  return render(
    <BrowserRouter>
      <Workspaces />
    </BrowserRouter>
  )
}

async function openAddDialog(buttonTitle = 'New part workspace') {
  wrap()
  await waitFor(() => expect(screen.getByText('Workspaces', { selector: '.sidebar-item-label' })).toBeInTheDocument())
  await act(async () => {
    fireEvent.click(screen.getByTitle(buttonTitle))
  })
  await waitFor(() => expect(screen.getByPlaceholderText('Workspace name')).toBeInTheDocument())
}

describe('Workspaces header create buttons', () => {
  it.each(['part', 'assembly', 'drawing'] as const)('draws the shared %s icon', async (kind) => {
    wrap()
    const button = await screen.findByTitle(`New ${kind} workspace`)
    expect(iconMaskSrc(button.querySelector('.icon'))).toBe(DOCUMENT_KIND_ICONS[kind])
    expect(button.querySelector('.material-icons')).toBeNull()
  })
})

describe('Workspaces create dialog', () => {
  it('creates a workspace titled part 1 when the name is left blank', async () => {
    await openAddDialog()

    await act(async () => {
      fireEvent.click(screen.getByText('Create'))
    })

    await waitFor(() => expect(screen.getByTitle('part 1')).toBeInTheDocument())
    expect(screen.queryByText('Create New Part Workspace')).not.toBeInTheDocument()
  })

  it.each([
    ['New part workspace', 'part 1'],
    ['New assembly workspace', 'assembly 1'],
    ['New drawing workspace', 'drawing 1'],
  ])('creates a blank %s with the default name %s', async (buttonTitle, expectedName) => {
    await openAddDialog(buttonTitle)

    await act(async () => {
      fireEvent.click(screen.getByText('Create'))
    })

    await waitFor(() => expect(screen.getByTitle(expectedName)).toBeInTheDocument())
  })

  it('increments the default name when a blank create follows one that landed', async () => {
    await openAddDialog()
    await act(async () => {
      fireEvent.click(screen.getByText('Create'))
    })
    await waitFor(() => expect(screen.getByTitle('part 1')).toBeInTheDocument())

    await act(async () => {
      fireEvent.click(screen.getByTitle('New part workspace'))
    })
    await waitFor(() => expect(screen.getByPlaceholderText('Workspace name')).toBeInTheDocument())
    await act(async () => {
      fireEvent.click(screen.getByText('Create'))
    })

    await waitFor(() => expect(screen.getByTitle('part 2')).toBeInTheDocument())
  })

  it('fills a gap in the default names against the store', async () => {
    const store = seedStore()
    await store.create('part 1', { docKind: 'part' })
    await store.create('part 3', { docKind: 'part' })

    await openAddDialog()
    await act(async () => {
      fireEvent.click(screen.getByText('Create'))
    })

    await waitFor(() => expect(screen.getByTitle('part 2')).toBeInTheDocument())
  })

  it('clears a failed-create message once a non-empty name is typed', async () => {
    await openAddDialog()
    const store = seedStore()
    vi.spyOn(store, 'create').mockRejectedValueOnce(new Error('quota exceeded'))

    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText('Workspace name'), { target: { value: 'bracket' } })
    })
    await act(async () => {
      fireEvent.click(screen.getByText('Create'))
    })
    await waitFor(() => expect(screen.getByText('quota exceeded')).toBeInTheDocument())

    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText('Workspace name'), { target: { value: 'other' } })
    })

    expect(screen.queryByText('quota exceeded')).not.toBeInTheDocument()
  })

  it('creates the workspace and closes the form after the message cleared', async () => {
    await openAddDialog()

    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText('Workspace name'), { target: { value: 'bracket' } })
    })
    await act(async () => {
      fireEvent.click(screen.getByText('Create'))
    })

    await waitFor(() => expect(screen.getByTitle('bracket')).toBeInTheDocument())
    expect(screen.queryByText('Create New Part Workspace')).not.toBeInTheDocument()
  })

  it('seeds the assembly kind on the cover entry when the assembly button is used', async () => {
    wrap()
    await waitFor(() => expect(screen.getByText('Workspaces', { selector: '.sidebar-item-label' })).toBeInTheDocument())

    await act(async () => { fireEvent.click(screen.getByTitle('New assembly workspace')) })
    expect(screen.getByText('Create New Assembly Workspace')).toBeInTheDocument()
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText('Workspace name'), { target: { value: 'gearbox' } })
    })
    await act(async () => { fireEvent.click(screen.getByText('Create')) })
    await waitFor(() => expect(screen.getByTitle('gearbox')).toBeInTheDocument())

    const store = seedStore()
    const [summary] = await store.list()
    expect(summary.docKind).toBe('assembly')
    const opened = await store.open(summary.workspace)
    const entry = opened.tree.manifest.entries[summary.coverEntry!]
    expect(entry.docKind).toBe('assembly')
  })

  it('reports a failed create inside the dialog instead of closing it', async () => {
    await openAddDialog()
    const store = seedStore()
    vi.spyOn(store, 'create').mockRejectedValueOnce(new Error('quota exceeded'))

    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText('Workspace name'), { target: { value: 'bracket' } })
    })
    await act(async () => {
      fireEvent.click(screen.getByText('Create'))
    })

    // A create that the store refused is a failure inside the dialog that owns
    // it, not a toast behind it: the typed name has to survive the failure.
    await waitFor(() => expect(screen.getByText('quota exceeded')).toBeInTheDocument())
    expect(screen.getByPlaceholderText('Workspace name')).toBeInTheDocument()
  })

  it('creates a part entry with an empty body when the part button is used', async () => {
    await openAddDialog()
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText('Workspace name'), { target: { value: 'bracket' } })
    })
    await act(async () => { fireEvent.click(screen.getByText('Create')) })
    await waitFor(() => expect(screen.getByTitle('bracket')).toBeInTheDocument())

    const store = seedStore()
    const [summary] = await store.list()
    expect(summary.docKind).toBe('part')
    const opened = await store.open(summary.workspace)
    expect(opened.tree.contents.get(summary.coverEntry!)?.text).toBe('')
  })
})

function EntrySentinel() {
  const { workspaceId, entryId } = useParams<{ workspaceId: string; entryId: string }>()
  return <div>EDITOR {workspaceId} {entryId}</div>
}

// The overview has a route below it: a create lands in the new workspace's
// document editor, not back on the grid.
function renderApp() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<Workspaces />} />
        <Route path="/workspaces/:workspaceId/entries/:entryId" element={<EntrySentinel />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('Workspaces create opens the new document', () => {
  it.each([
    ['New part workspace', 'part'],
    ['New assembly workspace', 'assembly'],
    ['New drawing workspace', 'drawing'],
  ])('opening a %s lands on its document route', async (buttonTitle, kind) => {
    renderApp()
    await waitFor(() => expect(screen.getByText('Workspaces', { selector: '.sidebar-item-label' })).toBeInTheDocument())

    await act(async () => { fireEvent.click(screen.getByTitle(buttonTitle)) })
    await act(async () => {
      fireEvent.change(screen.getByPlaceholderText('Workspace name'), { target: { value: `ws-${kind}` } })
    })
    await act(async () => { fireEvent.click(screen.getByText('Create')) })

    const editor = await screen.findByText(/^EDITOR /)
    const [, workspaceId, entryId] = (editor.textContent ?? '').split(' ')
    // A new workspace's one document shares its uuid, which is what makes the
    // entry route addressable from the id create answers with.
    expect(workspaceId).toBe(entryId)
    const [summary] = await seedStore().list()
    expect(summary.workspace).toBe(workspaceId)
    expect(summary.docKind).toBe(kind)
  })

  it('creates one workspace when Enter lands twice in the name field', async () => {
    renderApp()
    await waitFor(() => expect(screen.getByText('Workspaces', { selector: '.sidebar-item-label' })).toBeInTheDocument())

    await act(async () => { fireEvent.click(screen.getByTitle('New part workspace')) })
    const input = screen.getByPlaceholderText('Workspace name')
    await act(async () => {
      fireEvent.change(input, { target: { value: 'bracket' } })
    })
    // The field's Enter bypasses the disabled button, so the first press must
    // seal the dialog before the second can reach the store.
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('Create')).toBeDisabled()
    fireEvent.keyDown(input, { key: 'Enter' })

    await screen.findByText(/^EDITOR /)
    expect(await seedStore().list()).toHaveLength(1)
  })

  it('creates exactly one default-named workspace when Enter lands twice on a blank name', async () => {
    renderApp()
    await waitFor(() => expect(screen.getByText('Workspaces', { selector: '.sidebar-item-label' })).toBeInTheDocument())

    await act(async () => { fireEvent.click(screen.getByTitle('New part workspace')) })
    const input = screen.getByPlaceholderText('Workspace name')
    // The field's Enter bypasses the disabled button, so the first press must
    // seal the dialog before the second can reach the store. The list read
    // that picks the default name runs inside the same seal.
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByText('Create')).toBeDisabled()
    fireEvent.keyDown(input, { key: 'Enter' })

    await screen.findByText(/^EDITOR /)
    const summaries = await seedStore().list()
    expect(summaries).toHaveLength(1)
    expect(summaries[0].name).toBe('part 1')
  })
})
