import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { ReactNode } from 'react'

const carrierMock = vi.hoisted(() => ({
  readWorkspaceMeta: vi.fn(async (workspace: string) => ({ workspace, name: 'test' })),
}))
vi.mock('@/workspace/idbCarrier', () => carrierMock)

import Breadcrumb from '@/components/layout/Breadcrumb'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { clearNameCache, seedName } from '@/workspace/nameCache'

// A real workspace id, so "the nav never paints the id" is a claim about uuid
// text rather than about a two-letter fixture.
const wsUuid = '5e693044-1111-4222-8333-444455556666'
const uuidShaped = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

function renderAt(path: string, element: ReactNode) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/workspaces" element={element} />
        <Route path="/workspaces/:workspaceId" element={element} />
        <Route path="/workspaces/:workspaceId/entries/:entryId" element={element} />
      </Routes>
    </MemoryRouter>,
  )
}

// An open document's trail, once its workspace crumb has read its name, so the
// name load cannot land outside act() after the test's own assertions.
async function openDoc(element: ReactNode) {
  const view = renderAt('/workspaces/ws/entries/e1', element)
  await screen.findByText('test')
  return view
}

// Nothing in the trail opens a hint on hover. Each segment either repeats the
// text already on screen or, before the name lands, would leak the uuid the
// trail otherwise keeps off screen, so no segment carries a title at all.
function expectNoTitleInTrail(container: HTMLElement) {
  const nav = container.querySelector('.breadcrumb')
  expect(nav).toBeTruthy()
  expect(nav!.querySelectorAll('[title]')).toHaveLength(0)
}

describe('Breadcrumb', () => {
  beforeEach(() => {
    carrierMock.readWorkspaceMeta.mockClear()
    // The name cache is module state, so one case's seeds must not name the next
    // case's workspace (and its cold route must stay cold).
    clearNameCache()
    useUnsavedChangesStore.getState().setDirty(false)
    useUnsavedChangesStore.getState().dismissConfirm()
  })

  // J2: one segment per route level, and the ancestor is the way back up. The
  // library gets no crumb of its own -- a constant word on every route says
  // nothing about where you are, and the burger already goes there.
  it('renders no trail at all on the library route', () => {
    const { container } = renderAt('/workspaces', <Breadcrumb />)
    expect(container.querySelector('.breadcrumb')).toBeNull()
    expect(screen.queryByText('Workspaces')).toBeNull()
  })

  it('renders the workspace crumb as plain text on the workspace route', async () => {
    const { container } = renderAt('/workspaces/ws', <Breadcrumb />)
    await waitFor(() => expect(screen.getByText('test')).toBeTruthy())
    // The workspace is where you already are, so nothing in the trail links.
    expect(screen.queryByRole('link')).toBeNull()
    expectNoTitleInTrail(container)
  })

  it('links the workspace from an open document', async () => {
    const { container } = await openDoc(<Breadcrumb docName="bracket" onRename={async () => true} />)
    const hrefs = screen.getAllByRole('link').map(link => link.getAttribute('href'))
    expect(hrefs).toEqual(['/workspaces/ws'])
    expect(screen.getByText('bracket')).toBeTruthy()
    expectNoTitleInTrail(container)
  })

  // The trail is the only way out of an editor, so it must not walk away from
  // unsaved edits without asking.
  it('holds an ancestor navigation back while the document is dirty', async () => {
    useUnsavedChangesStore.getState().setDirty(true)
    await openDoc(<Breadcrumb docName="bracket" onRename={async () => true} />)
    fireEvent.click(screen.getAllByRole('link')[0])
    expect(useUnsavedChangesStore.getState().pendingCallback).not.toBeNull()
  })

  // The document name is the page you are on, not a control: the rename is the
  // visible button after it, the same rename icon an edit card carries.
  it('shows the document name as the current page with no hover title', async () => {
    const { container } = await openDoc(<Breadcrumb docName="bracket" onRename={async () => true} />)
    const name = screen.getByText('bracket')
    expect(name.tagName).toBe('SPAN')
    expect(name).toHaveAttribute('aria-current', 'page')
    expect(name).not.toHaveAttribute('title')
    expect(screen.queryByRole('button', { name: 'bracket' })).toBeNull()
    expectNoTitleInTrail(container)
  })

  it('does nothing when the name itself is clicked', async () => {
    const onRename = vi.fn(async () => true)
    await openDoc(<Breadcrumb docName="bracket" onRename={onRename} />)
    fireEvent.click(screen.getByText('bracket'))
    expect(screen.queryByText('Rename Document')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('opens the rename dialog from the rename button, seeded with the name', async () => {
    await openDoc(<Breadcrumb docName="bracket" onRename={async () => true} />)
    const button = screen.getByRole('button', { name: 'Rename document' })
    expect(button).toHaveAttribute('title', 'Rename document')
    // The icon goes through the masked Icon, so it wears the button's colour.
    expect(button.querySelector('.icon')).not.toBeNull()
    fireEvent.click(button)
    expect(screen.getByText('Rename Document')).toBeTruthy()
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('bracket')
  })

  it('confirms the trimmed name and closes', async () => {
    const onRename = vi.fn(async () => true)
    await openDoc(<Breadcrumb docName="bracket" onRename={onRename} />)
    fireEvent.click(screen.getByRole('button', { name: 'Rename document' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '  plate  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    await waitFor(() => expect(onRename).toHaveBeenCalledWith('plate'))
    await waitFor(() => expect(screen.queryByText('Rename Document')).toBeNull())
  })

  it('closes on an unchanged name without renaming', async () => {
    const onRename = vi.fn(async () => true)
    await openDoc(<Breadcrumb docName="bracket" onRename={onRename} />)
    fireEvent.click(screen.getByRole('button', { name: 'Rename document' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' bracket ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    await waitFor(() => expect(screen.queryByText('Rename Document')).toBeNull())
    expect(onRename).not.toHaveBeenCalled()
  })

  it('refuses an empty name without renaming', async () => {
    const onRename = vi.fn(async () => true)
    await openDoc(<Breadcrumb docName="bracket" onRename={onRename} />)
    fireEvent.click(screen.getByRole('button', { name: 'Rename document' }))
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onRename).not.toHaveBeenCalled()
  })

  it('cancels on Escape without renaming', async () => {
    const onRename = vi.fn(async () => true)
    await openDoc(<Breadcrumb docName="bracket" onRename={onRename} />)
    fireEvent.click(screen.getByRole('button', { name: 'Rename document' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'plate' } })
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('Rename Document')).toBeNull())
    expect(onRename).not.toHaveBeenCalled()
    expect(screen.getByText('bracket')).toBeTruthy()
  })

  // A refused rename (a taken name, a failed write) leaves the typed name in
  // the open dialog, so the user corrects it instead of starting over.
  it('keeps the dialog open with the typed name when the rename is refused', async () => {
    const onRename = vi.fn(async () => false)
    await openDoc(<Breadcrumb docName="bracket" onRename={onRename} />)
    fireEvent.click(screen.getByRole('button', { name: 'Rename document' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'plate' } })
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    await waitFor(() => expect(onRename).toHaveBeenCalledWith('plate'))
    expect(screen.getByText('Rename Document')).toBeTruthy()
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('plate')
  })

  it('renders no rename button without a rename handler', async () => {
    await openDoc(<Breadcrumb docName="bracket" />)
    expect(screen.getByText('bracket')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Rename document' })).toBeNull()
  })

  it('renders no rename button on the workspace level', async () => {
    renderAt('/workspaces/ws', <Breadcrumb onRename={async () => true} />)
    await waitFor(() => expect(screen.getByText('test')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Rename document' })).toBeNull()
  })

  // A document with no name yet still occupies the last crumb.
  it('shows the fallback name for an unnamed document and renames from empty', async () => {
    const { container } = await openDoc(<Breadcrumb docName={null} fallbackName="Untitled Assembly" onRename={async () => true} />)
    const fallback = screen.getByText('Untitled Assembly')
    expect(fallback).toHaveAttribute('aria-current', 'page')
    expect(fallback).not.toHaveAttribute('title')
    expectNoTitleInTrail(container)
    fireEvent.click(screen.getByRole('button', { name: 'Rename document' }))
    // The placeholder is not the name, so the field starts empty.
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('')
  })

  // The workspace id is a uuid, so it must never be the crumb's visible text. On
  // a cold route whose read fails the crumb keeps a neutral placeholder, and the
  // trail carries no hover hint that would put the id back on screen.
  it('shows a placeholder instead of the workspace id when the meta read fails', async () => {
    carrierMock.readWorkspaceMeta.mockRejectedValueOnce(new Error('gone'))
    const { container } = renderAt(`/workspaces/${wsUuid}`, <Breadcrumb />)
    // Let the rejected read's state write land inside the test.
    await act(async () => {})

    const nav = container.querySelector('.breadcrumb')!
    expect(nav.querySelector('.breadcrumb-placeholder')?.textContent).toBe('…')
    expect(nav.textContent).not.toMatch(uuidShaped)
    expectNoTitleInTrail(container)
  })

  // The document route gets the same rule while its meta read is still in
  // flight: the link is there, labelled by the placeholder and hinted by nothing.
  it('shows the placeholder on the document route while the name read is pending', () => {
    carrierMock.readWorkspaceMeta.mockReturnValueOnce(new Promise<never>(() => {}))
    const { container } = renderAt(`/workspaces/${wsUuid}/entries/e1`, <Breadcrumb docName="bracket" />)

    const link = screen.getByRole('link')
    expect(link.querySelector('.breadcrumb-placeholder')?.textContent).toBe('…')
    expect(link).not.toHaveAttribute('title')
    expect(container.querySelector('.breadcrumb')!.textContent).not.toMatch(uuidShaped)
    expect(screen.getByText('bracket')).toBeTruthy()
    expectNoTitleInTrail(container)
  })

  // A route the app has already named (Create, the library, a rename) paints the
  // name on the first render, so the placeholder never appears there.
  it('names a warm workspace on the first render', () => {
    seedName('ws', 'Playground')
    carrierMock.readWorkspaceMeta.mockReturnValueOnce(new Promise<never>(() => {}))

    renderAt('/workspaces/ws', <Breadcrumb />)

    expect(screen.getByText('Playground')).toBeTruthy()
    expect(screen.queryByText('…')).toBeNull()
  })

  // The guarded crumb defers its navigation to the unsaved-changes dialog. The
  // rendered href already carries the router basename, so navigating to it
  // prefixed the base twice and confirming landed on a blank, unmatched route.
  it('confirming the guard lands on the workspace under a non-root basename', async () => {
    useUnsavedChangesStore.getState().setDirty(true)
    render(
      <MemoryRouter basename="/oversolved" initialEntries={['/oversolved/workspaces/ws/entries/e1']}>
        <Routes>
          <Route path="/workspaces/:workspaceId" element={<p>workspace page</p>} />
          <Route path="/workspaces/:workspaceId/entries/:entryId" element={<Breadcrumb docName="Part" />} />
        </Routes>
      </MemoryRouter>,
    )
    fireEvent.click(await screen.findByRole('link'))
    act(() => {
      useUnsavedChangesStore.getState().pendingCallback!()
      useUnsavedChangesStore.getState().dismissConfirm()
    })
    expect(screen.getByText('workspace page')).toBeTruthy()
  })
})
