/**
 * Page-level proof of the assembly tree's batched visibility verb: Hide/Show
 * reads the row-selection set when the right-clicked row is part of it, and
 * writes the whole set as ONE undo entry. A clicked row outside the set acts
 * alone, and every other verb (Delete included) stays single-target on the
 * primary subject. The range itself is the tree's Shift+click, covered by
 * AssemblyTree.rangeSelect; here it is made through the same clicks so the page
 * reads the real selection.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { forwardRef, useImperativeHandle, type ReactNode } from 'react'
import { screen, fireEvent, act, waitFor } from '@testing-library/react'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { readRowSelection } from '@/utils/assemblySelection'

const h = vi.hoisted(() => ({
  loadContent: 'kind: assembly\nfeatures: []',
  partContent: 'features: []',
  list: [] as Array<{ uuid: string; name: string; kind?: string; meta?: { rev: number } }>,
  solveAssemblyViaWorker: vi.fn(),
}))

vi.mock('@/adapters/backend', () => ({
  backendBundle: {
    documents: {
      load: vi.fn(async (id: string) => ({
        content: id === 'asm-1' ? h.loadContent : h.partContent,
        name: 'My Assembly',
      })),
      list: vi.fn(async () => h.list),
      save: vi.fn(),
      thumbnailUrl: () => null,
    },
    cloudDocuments: null,
  },
}))

vi.mock('react-router-dom', () => ({
  useLocation: () => ({ pathname: '/workspaces/ws/entries/test-uuid' }),
  useParams: () => ({ workspaceId: 'ws', entryId: 'test-uuid' }),
  useNavigate: () => vi.fn(),
  useHref: (to: string) => to,
  Link: ({ to, children, ...props }: { to: string; children?: ReactNode }) =>
    <a href={to} {...props}>{children}</a>,
}))

// The viewport needs WebGL; the menu is opened by right-clicking a tree row, so
// the page only has to mount it.
vi.mock('@/components/Viewport/AssemblyViewport', () => ({
  default: forwardRef((_props, ref) => {
    useImperativeHandle(ref, () => ({ captureScreenshotForSaving: vi.fn(async () => null) }))
    return <div data-testid="assembly-viewport" />
  }),
}))
vi.mock('@/kernel/worker/anchorSolverClient', () => ({
  solveAssemblyViaWorker: h.solveAssemblyViaWorker,
  setRelayHandlers: vi.fn(),
  clearRelayHandlers: vi.fn(),
}))
vi.mock('@/kernel/worker/solverClient', () => ({
  buildBundleViaWorker: vi.fn(),
  exportAssemblyViaWorker: vi.fn(),
}))
vi.mock('@/utils/core/downloadBlob', () => ({ downloadBlob: vi.fn() }))

import { executeCommand } from '@/hooks/commandRegistry'
import { tick, renderEditor, installSessionFromList } from './AssemblyEditor.harness'

// Four placements of one part, so the rows read Bracket, Bracket (2), ...
const FOUR_UP = [
  'kind: assembly',
  'features:',
  ...['a', 'b', 'c', 'd'].flatMap(handle => [
    `  - id: f${handle}`,
    '    kind: part_instance',
    '    instance:',
    `      handle: ${handle}`,
    '      doc_id: part-1',
    '      doc_rev: 1',
    '      transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }',
  ]),
  '',
].join('\n')

const NAMES = ['Bracket', 'Bracket (2)', 'Bracket (3)', 'Bracket (4)']

function treeRow(name: string): HTMLElement {
  const span = [...document.querySelectorAll('.feature-name')].find(node => node.textContent === name)
  if (!span) throw new Error(`row not found: ${name}`)
  return span.closest('.feature-item') as HTMLElement
}

function clickRow(name: string, shiftKey = false) {
  fireEvent.click(treeRow(name), { shiftKey })
}

function rightClickRow(name: string) {
  fireEvent.contextMenu(treeRow(name))
}

async function menuItem(name: string): Promise<HTMLElement> {
  const menu = document.querySelector('.tile-menu')
  if (!menu) throw new Error('no menu is open')
  const tile = [...menu.querySelectorAll<HTMLElement>('.tile-menu-tile')]
    .find(node => node.getAttribute('aria-label') === name)
  if (!tile) {
    throw new Error(`no "${name}" in: ${[...menu.querySelectorAll('.tile-menu-tile')].map(n => n.getAttribute('aria-label')).join(', ')}`)
  }
  return tile
}

function visible(): boolean[] {
  return useAssemblyStore.getState().instances.map(inst => inst.visible !== false)
}

function undoStack(): unknown[] {
  return useAssemblyStore.getState().undoStack
}

function rows(): ReadonlySet<string> {
  return readRowSelection(useAssemblyStore.getState().rowSelection, 'part')
}

function handles(): string[] {
  return useAssemblyStore.getState().instances.map(inst => inst.handle)
}

async function renderLoaded() {
  renderEditor()
  await waitFor(() => expect(useAssemblyStore.getState().instances).toHaveLength(4))
  // The row labels come from the workspace list, so wait for the names too.
  await waitFor(() => expect(screen.getByText('Bracket (3)')).toBeTruthy())
  // The load clears the history; make the count start from a known zero.
  await waitFor(() => expect(useAssemblyStore.getState().undoStack).toHaveLength(0))
}

beforeEach(() => {
  vi.clearAllMocks()
  h.loadContent = FOUR_UP
  h.list = [{ uuid: 'part-1', name: 'Bracket', kind: 'part', meta: { rev: 1 } }]
  h.solveAssemblyViaWorker.mockResolvedValue({ payload: { transforms: {}, bodies: {} } })
  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  useAssemblyStore.setState({ undoStack: [], redoStack: [], subject: null, rowSelection: null })
  installSessionFromList(h)
})

describe('assembly batch visibility menu', () => {
  it('hides every row of the range in one undo entry, and one undo restores all', async () => {
    await renderLoaded()
    clickRow(NAMES[0])
    clickRow(NAMES[2], true)
    expect(rows()).toEqual(new Set(['a', 'b', 'c']))

    rightClickRow(NAMES[0])
    fireEvent.click(await menuItem('Hide 3 items'))
    await tick()

    expect(visible()).toEqual([false, false, false, true])
    expect(undoStack()).toHaveLength(1)

    act(() => { executeCommand('undo') })
    await tick()
    await tick()
    expect(visible()).toEqual([true, true, true, true])
    expect(undoStack()).toHaveLength(0)
  })

  it('shows the same range again, two undo entries in total', async () => {
    await renderLoaded()
    clickRow(NAMES[0])
    clickRow(NAMES[2], true)
    rightClickRow(NAMES[0])
    fireEvent.click(await menuItem('Hide 3 items'))
    await tick()
    expect(visible()).toEqual([false, false, false, true])
    expect(undoStack()).toHaveLength(1)

    // The hiding wrote the doc, not the rows: the range is still selected.
    expect(rows()).toEqual(new Set(['a', 'b', 'c']))
    rightClickRow(NAMES[0])
    fireEvent.click(await menuItem('Show 3 items'))
    await tick()

    expect(visible()).toEqual([true, true, true, true])
    expect(undoStack()).toHaveLength(2)
  })

  it('right-clicking a row outside the range acts on that row alone', async () => {
    await renderLoaded()
    clickRow(NAMES[0])
    clickRow(NAMES[2], true)
    expect(rows()).toEqual(new Set(['a', 'b', 'c']))

    // The fourth row is outside the range, so the press selects it alone.
    rightClickRow(NAMES[3])
    fireEvent.click(await menuItem('Hide'))
    await tick()

    expect(visible()).toEqual([true, true, true, false])
    expect(rows()).toEqual(new Set(['d']))
    expect(undoStack()).toHaveLength(1)
  })

  it('Delete with a range selected still deletes only the primary, and prunes its row', async () => {
    await renderLoaded()
    clickRow(NAMES[0])
    clickRow(NAMES[2], true)
    // The clicked row is the primary subject; the range is the row layer.
    expect(useAssemblyStore.getState().subject).toEqual({ kind: 'part', handle: 'c', from: 'tree' })

    act(() => { executeCommand('delete_selected') })
    await tick()
    await tick()

    expect(handles()).toEqual(['a', 'b', 'd'])
    expect(useAssemblyStore.getState().subject).toBeNull()
    // Only the deleted row left the set; the rest is still selected.
    expect(rows()).toEqual(new Set(['a', 'b']))
  })

  it('clearing the selection (an empty-space click) removes the row highlight and the batch', async () => {
    await renderLoaded()
    clickRow(NAMES[0])
    clickRow(NAMES[2], true)
    expect(document.querySelectorAll('.feature-item.selected')).toHaveLength(3)

    // The viewport's missed click runs the same explicit deselect.
    act(() => { useAssemblyStore.getState().selectPart(null) })
    await tick()

    expect(rows().size).toBe(0)
    expect(document.querySelectorAll('.feature-item.selected')).toHaveLength(0)
    // The next row menu resolves no stale range: one target, no count.
    rightClickRow(NAMES[0])
    await menuItem('Hide')
  })

  it('the row menu Delete names the clicked row alone, and its row is pruned', async () => {
    await renderLoaded()
    clickRow(NAMES[0])
    clickRow(NAMES[2], true)

    // Row b is inside the range: the menu keeps the range, but Delete is still
    // one target (the row it was opened on).
    rightClickRow(NAMES[1])
    fireEvent.click(await menuItem('Delete'))
    await tick()
    await tick()

    expect(handles()).toEqual(['a', 'c', 'd'])
    expect(rows()).toEqual(new Set(['a', 'c']))
    expect(undoStack()).toHaveLength(1)
  })
})
