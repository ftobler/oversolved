/**
 * Page-level proof of the assembly part menu's Align action: one click snaps
 * the clicked instance to the nearest 45-degree orientation and moves its
 * origin to the assembly origin, as one undo entry and one solve, while the
 * instance editor's open pose basis is committed and closed first.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { forwardRef, useImperativeHandle, type ReactNode } from 'react'
import { screen, fireEvent, act, waitFor } from '@testing-library/react'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { instanceRotation } from '@/utils/assemblyMutations'
import { quatFromEulerXyz } from '@/utils/transform3d'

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

interface DocPart {
  handle: string
  tx?: number
  rz?: number
  fixed?: boolean
}

function alignDoc(parts: readonly DocPart[]): string {
  const lines = ['kind: assembly', 'features:']
  for (const part of parts) {
    const [qx, qy, qz, qw] = quatFromEulerXyz([0, 0, ((part.rz ?? 0) * Math.PI) / 180])
    lines.push(
      `  - id: f${part.handle}`,
      '    kind: part_instance',
      '    instance:',
      `      handle: ${part.handle}`,
      '      doc_id: part-1',
      '      doc_rev: 1',
      `      transform: { tx: ${part.tx ?? 0}, ty: 0, tz: 0, qx: ${qx}, qy: ${qy}, qz: ${qz}, qw: ${qw} }`,
    )
    if (part.fixed) lines.push('      fixed: true')
  }
  lines.push('')
  return lines.join('\n')
}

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

function menuItem(name: string): HTMLElement {
  const menu = document.querySelector('.tile-menu')
  if (!menu) throw new Error('no menu is open')
  const tile = [...menu.querySelectorAll<HTMLElement>('.tile-menu-tile')]
    .find(node => node.getAttribute('aria-label') === name)
  if (!tile) throw new Error(`no "${name}" menu item`)
  return tile
}

function alignRow(name: string) {
  rightClickRow(name)
  fireEvent.click(menuItem('Align'))
}

function undoLabels(): string[] {
  return useAssemblyStore.getState().undoStack.map(entry => entry.label)
}

async function renderLoaded() {
  renderEditor()
  await waitFor(() => expect(useAssemblyStore.getState().instances.length).toBeGreaterThan(0))
  await waitFor(() => expect(screen.getByText('Bracket')).toBeTruthy())
  await waitFor(() => expect(h.solveAssemblyViaWorker).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(useAssemblyStore.getState().undoStack).toHaveLength(0))
}

beforeEach(() => {
  vi.clearAllMocks()
  h.loadContent = alignDoc([{ handle: 'a', tx: 5, rz: 30 }])
  h.list = [{ uuid: 'part-1', name: 'Bracket', kind: 'part', meta: { rev: 1 } }]
  h.solveAssemblyViaWorker.mockResolvedValue({ payload: { transforms: {}, bodies: {} } })
  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  useAssemblyStore.setState({
    undoStack: [], redoStack: [], subject: null, rowSelection: null,
    editingSubject: { kind: 'none' },
  })
  installSessionFromList(h)
})

describe('assembly Align menu action', () => {
  it('snaps the clicked part to the origin and 45-degree rotation as one undo entry and solve', async () => {
    await renderLoaded()
    const before = h.solveAssemblyViaWorker.mock.calls.length
    alignRow('Bracket')
    await waitFor(() => expect(useAssemblyStore.getState().undoStack).toHaveLength(1))
    await waitFor(() => expect(h.solveAssemblyViaWorker).toHaveBeenCalledTimes(before + 1))

    expect(undoLabels()).toEqual(['Align part'])
    const aligned = useAssemblyStore.getState().instances[0]
    expect([aligned.transform.tx, aligned.transform.ty, aligned.transform.tz]).toEqual([0, 0, 0])
    const rotation = instanceRotation(aligned)
    expect(rotation.rx).toBeCloseTo(0, 9)
    expect(rotation.ry).toBeCloseTo(0, 9)
    expect(rotation.rz).toBeCloseTo(45, 9)

    act(() => { executeCommand('undo') })
    await waitFor(() => expect(useAssemblyStore.getState().undoStack).toHaveLength(0))
    const restored = useAssemblyStore.getState().instances[0]
    expect(restored.transform.tx).toBe(5)
    expect(instanceRotation(restored).rz).toBeCloseTo(30, 9)
  })

  it('aligns a fixed target and keeps its fixed flag', async () => {
    h.loadContent = alignDoc([{ handle: 'a', tx: 5, rz: 30, fixed: true }])
    await renderLoaded()
    alignRow('Bracket')
    await waitFor(() => expect(useAssemblyStore.getState().undoStack).toHaveLength(1))
    const aligned = useAssemblyStore.getState().instances[0]
    expect(aligned.fixed).toBe(true)
    expect(aligned.transform.tx).toBe(0)
    expect(instanceRotation(aligned).rz).toBeCloseTo(45, 9)
  })

  it('leaves a free part aligned when it has no mates', async () => {
    await renderLoaded()
    alignRow('Bracket')
    await waitFor(() => expect(useAssemblyStore.getState().undoStack).toHaveLength(1))
    await tick()
    const aligned = useAssemblyStore.getState().instances[0]
    expect(aligned.fixed).toBeFalsy()
    expect(aligned.transform.tx).toBe(0)
    expect(instanceRotation(aligned).rz).toBeCloseTo(45, 9)
  })

  it('records nothing and requests no solve for an already aligned canonical part', async () => {
    h.loadContent = alignDoc([{ handle: 'a', tx: 0, rz: 0 }])
    await renderLoaded()
    const before = h.solveAssemblyViaWorker.mock.calls.length
    alignRow('Bracket')
    await tick()
    await tick()
    expect(undoLabels()).toEqual([])
    expect(h.solveAssemblyViaWorker).toHaveBeenCalledTimes(before)
  })

  it('canonicalises a near-aligned solved pose once, then the next Align does nothing', async () => {
    h.loadContent = alignDoc([{ handle: 'a', tx: 0, rz: 0 }])
    await renderLoaded()
    const handle = useAssemblyStore.getState().instances[0].handle
    const [qx, qy, qz, qw] = quatFromEulerXyz([0, 0, (44.999999 * Math.PI) / 180])
    act(() => {
      useAssemblyStore.setState({
        transforms: { [handle]: { tx: 2, ty: 0, tz: 0, qx, qy, qz, qw } },
      })
    })
    const before = h.solveAssemblyViaWorker.mock.calls.length
    alignRow('Bracket')
    await waitFor(() => expect(useAssemblyStore.getState().undoStack).toHaveLength(1))
    await waitFor(() => expect(h.solveAssemblyViaWorker).toHaveBeenCalledTimes(before + 1))
    expect(undoLabels()).toEqual(['Align part'])
    const aligned = useAssemblyStore.getState().instances[0]
    expect(aligned.transform.tx).toBe(0)
    expect(instanceRotation(aligned).rz).toBeCloseTo(45, 9)

    const afterFirst = h.solveAssemblyViaWorker.mock.calls.length
    await tick()
    alignRow('Bracket')
    await tick()
    await tick()
    expect(undoLabels()).toEqual(['Align part'])
    expect(h.solveAssemblyViaWorker).toHaveBeenCalledTimes(afterFirst)
  })

  it('runs the same Align command from the viewport right-click menu', async () => {
    await renderLoaded()
    const handle = useAssemblyStore.getState().instances[0].handle
    act(() => { useAssemblyStore.getState().openContextMenu([40, 60], { kind: 'part', handle }) })
    const menu = document.querySelector('.tile-menu') as HTMLElement
    expect([...menu.querySelectorAll('.tile-menu-tile')].map(node => node.getAttribute('aria-label')))
      .toContain('Align')
    fireEvent.click(menuItem('Align'))
    await waitFor(() => expect(useAssemblyStore.getState().undoStack).toHaveLength(1))
    expect(undoLabels()).toEqual(['Align part'])
    const aligned = useAssemblyStore.getState().instances[0]
    expect(aligned.transform.tx).toBe(0)
    expect(instanceRotation(aligned).rz).toBeCloseTo(45, 9)
  })

  it('commits the open instance editor step, closes the card, and records both entries', async () => {
    await renderLoaded()
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    fireEvent.change(screen.getByLabelText('Position X, millimetres'), { target: { value: '7' } })
    await tick()
    expect(document.querySelector('.feature-edit-panel')).not.toBeNull()

    const handle = useAssemblyStore.getState().instances[0].handle
    act(() => { useAssemblyStore.getState().openContextMenu([40, 60], { kind: 'part', handle }) })
    fireEvent.click(menuItem('Align'))
    await waitFor(() => expect(useAssemblyStore.getState().undoStack).toHaveLength(2))

    expect(undoLabels()).toEqual(['Set position', 'Align part'])
    expect(useAssemblyStore.getState().editingSubject.kind).toBe('none')
    expect(document.querySelector('.feature-edit-panel')).toBeNull()
    expect(screen.queryByLabelText('Position X, millimetres')).toBeNull()
    const aligned = useAssemblyStore.getState().instances[0]
    expect(aligned.transform.tx).toBe(0)
    expect(instanceRotation(aligned).rz).toBeCloseTo(45, 9)
  })

  it('aligns only the clicked instance when several part rows are selected', async () => {
    h.loadContent = alignDoc([
      { handle: 'a', tx: 5, rz: 30 },
      { handle: 'b', tx: 8, rz: -20 },
    ])
    await renderLoaded()
    clickRow('Bracket')
    clickRow('Bracket (2)', true)
    expect(useAssemblyStore.getState().rowSelection).not.toBeNull()

    rightClickRow('Bracket')
    fireEvent.click(menuItem('Align'))
    await waitFor(() => expect(useAssemblyStore.getState().undoStack).toHaveLength(1))

    const [a, b] = useAssemblyStore.getState().instances
    expect(a.transform.tx).toBe(0)
    expect(instanceRotation(a).rz).toBeCloseTo(45, 9)
    expect(b.transform.tx).toBe(8)
    expect(instanceRotation(b).rz).toBeCloseTo(-20, 6)
  })
})
