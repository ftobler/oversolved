import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import type { EntryMeta } from '@/workspace/types'
import type { WorkspaceSession } from '@/workspace/session'
import { resetWorkspaceIdb } from '@/workspace/__tests__/idbHarness'
import { readEntryOrderIds, writeEntryOrderIds } from '@/workspace/entryOrder'
import { installPointerEventStub } from '@/testing/pointerEventStub'

// jsdom has no PointerEvent; without the stub fireEvent drops button, id and type.
installPointerEventStub('mouse')

const storeMock = vi.hoisted(() => ({
  list: vi.fn(async () => [{
    workspace: 'ws', name: 'test', entryCount: 2, size: 1024, rev: 1,
    createdAt: 0, updatedAt: 0, coverEntry: 'p1',
  }]),
}))

vi.mock('@/workspace/store', () => ({ getWorkspaceStore: () => storeMock }))

vi.mock('@/hooks/usePreview', () => ({ usePreview: () => undefined }))

import WorkspaceView from '@/pages/WorkspaceView'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'

// The rows are a list of links built on pointer events. The browser's native
// drag on the thumbnail image is the gesture killer the report describes: it
// fires pointercancel as soon as the pointer moves. These tests pin that a row
// in Custom order refuses it, while Date order keeps the native drag.
const entries: EntryMeta[] = [
  { id: 'p1', path: 'documents/Bracket.yaml', kind: 'document', name: 'Bracket', docKind: 'part', rev: 1, updatedAt: 0 },
  { id: 'a1', path: 'documents/Gearbox.yaml', kind: 'document', name: 'Gearbox', docKind: 'assembly', rev: 1, updatedAt: 0 },
]

function installSession(all: EntryMeta[] = entries) {
  const session = {
    workspace: 'ws',
    listEntries: vi.fn(async () => all),
    savedRevs: vi.fn(async () => new Map(all.map(entry => [entry.id, entry.rev ?? 0]))),
    readEntry: vi.fn(),
    writeEntry: vi.fn(),
    resolveFile: vi.fn(async () => undefined),
    referencesOf: vi.fn(async () => []),
    referenceEdges: vi.fn(async () => ({})),
  }
  useWorkspaceSessionStore.setState({ session: session as unknown as WorkspaceSession })
}

function renderView() {
  return render(
    <MemoryRouter initialEntries={['/workspaces/ws']}>
      <Routes>
        <Route path="/workspaces/:workspaceId" element={<WorkspaceView />} />
      </Routes>
    </MemoryRouter>,
  )
}

const row = (name: string) =>
  screen.getByText(name, { selector: '.workspace-entry-name' }).closest('.workspace-entry-row') as HTMLElement
const face = (name: string) => row(name).querySelector('.workspace-entry-preview') as HTMLElement
const press = (el: HTMLElement, pointerType = 'mouse') => fireEvent.pointerDown(el, {
  bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, pointerType, clientX: 20, clientY: 20,
})
const release = () => fireEvent.pointerUp(window, { pointerId: 1, clientX: 20, clientY: 20 })
const move = (y: number, buttons = 1) =>
  fireEvent.pointerMove(window, { pointerId: 1, buttons, clientX: 20, clientY: y })
const names = () =>
  Array.from(document.querySelectorAll('.workspace-entry-name')).map(el => el.textContent)
const custom = () => fireEvent.click(screen.getByRole('button', { name: 'Custom' }))
const date = () => fireEvent.click(screen.getByRole('button', { name: 'Date' }))

beforeEach(() => {
  resetWorkspaceIdb()
  localStorage.clear()
  useWorkspaceSessionStore.setState({ session: null })
  useUnsavedChangesStore.getState().setDirty(false)
  storeMock.list.mockClear()
})

describe('WorkspaceView row drag', () => {
  it('refuses the native drag on rows in Custom, and only there', async () => {
    installSession()
    renderView()
    await screen.findByText('Bracket')

    // Date keeps the browser's native drag on the row's image and name.
    expect(row('Bracket')).not.toHaveClass('draggable')
    expect(fireEvent.dragStart(face('Bracket'))).toBe(true)
    expect(fireEvent.dragStart(screen.getByText('Bracket', { selector: '.workspace-entry-name' }))).toBe(true)

    custom()
    await waitFor(() => expect(row('Bracket')).toHaveClass('draggable'))
    expect(fireEvent.dragStart(face('Bracket'))).toBe(false)
    expect(fireEvent.dragStart(screen.getByText('Bracket', { selector: '.workspace-entry-name' }))).toBe(false)

    date()
    await waitFor(() => expect(row('Bracket')).not.toHaveClass('draggable'))
    expect(fireEvent.dragStart(face('Bracket'))).toBe(true)
  })

  it('refuses the touch callout menu while a gesture is pending, so a hold cannot cancel it', async () => {
    installSession()
    renderView()
    await screen.findByText('Bracket')
    custom()
    await waitFor(() => expect(row('Bracket')).toHaveClass('draggable'))

    // No gesture, so a right click still opens the browser's menu.
    expect(fireEvent.contextMenu(face('Bracket'))).toBe(true)

    // A mouse press is not the touch hold, so its menu is untouched either.
    press(row('Bracket'))
    expect(fireEvent.contextMenu(face('Bracket'))).toBe(true)
    release()

    press(row('Bracket'), 'touch')
    expect(fireEvent.contextMenu(face('Bracket'))).toBe(false)
    release()
    expect(fireEvent.contextMenu(face('Bracket'))).toBe(true)
  })

  it('lifts a held row, and nothing when the release of the press was lost', async () => {
    installSession()
    renderView()
    await screen.findByText('Bracket')
    custom()
    await waitFor(() => expect(row('Bracket')).toHaveClass('draggable'))

    press(row('Bracket'))
    move(60, 0)
    // The gesture is over, so a later button drag from elsewhere lifts nothing.
    move(80)
    expect(document.querySelector('.workspace-entry-row.dragging')).toBeNull()

    press(row('Bracket'))
    move(60)
    expect(document.querySelector('.workspace-entry-row.dragging')).not.toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
  })

  it('puts a lifted row back when its release was lost', async () => {
    installSession()
    renderView()
    await screen.findByText('Bracket')
    custom()
    await waitFor(() => expect(row('Bracket')).toHaveClass('draggable'))
    const before = names()

    press(row('Bracket'))
    move(60)
    expect(document.querySelector('.workspace-entry-row.dragging')).not.toBeNull()
    move(60, 0)
    expect(document.querySelector('.workspace-entry-row.dragging')).toBeNull()
    release()
    expect(names()).toEqual(before)
    // A drop writes the order even when it lands where it started.
    expect(await readEntryOrderIds('ws')).toEqual([])
  })

  it('reorders a drawing among the drawings and leaves every other section as it was', async () => {
    const doc = (id: string, name: string, docKind: string): EntryMeta =>
      ({ id, path: `documents/${name}.yaml`, kind: 'document', name, docKind, rev: 1, updatedAt: 0 })
    // The stored list interleaves the sections, and a document of an unknown
    // kind sits between the drawings: it is not one of their slots.
    installSession([
      ...entries, doc('p2', 'Plate', 'part'),
      doc('d1', 'Layout', 'drawing'), doc('d2', 'Detail', 'drawing'), doc('u1', 'Harness', 'wiring'),
    ])
    await writeEntryOrderIds('ws', ['p2', 'd1', 'u1', 'a1', 'd2', 'p1'])
    renderView()
    await screen.findByText('Layout')
    custom()
    await waitFor(() => expect(names()).toEqual(['Plate', 'Bracket', 'Gearbox', 'Layout', 'Detail', 'Harness']))

    // jsdom lays nothing out, so every row's midpoint is 0 and a drop at 60
    // lands behind the section's last row.
    press(row('Layout'))
    move(60)
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 20, clientY: 60 })

    expect(names()).toEqual(['Plate', 'Bracket', 'Gearbox', 'Detail', 'Layout', 'Harness'])
    await waitFor(async () =>
      expect(await readEntryOrderIds('ws')).toEqual(['p2', 'd2', 'u1', 'a1', 'd1', 'p1']))
  })

  it('keeps the slot of a trashed row, so a restore puts it back where it was', async () => {
    const part = (id: string, name: string, extra: Partial<EntryMeta> = {}): EntryMeta =>
      ({ id, path: `documents/${name}.yaml`, kind: 'document', name, docKind: 'part', rev: 1, updatedAt: 0, ...extra })
    installSession([part('p1', 'Bracket'), part('p2', 'Plate', { trashed: true }), part('p3', 'Shaft')])
    await writeEntryOrderIds('ws', ['p1', 'p2', 'p3'])
    renderView()
    await screen.findByText('Shaft')
    custom()
    await waitFor(() => expect(names()).toEqual(['Bracket', 'Shaft']))

    press(row('Bracket'))
    move(60)
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 20, clientY: 60 })

    await waitFor(async () => expect(await readEntryOrderIds('ws')).toEqual(['p3', 'p2', 'p1']))
  })
})
