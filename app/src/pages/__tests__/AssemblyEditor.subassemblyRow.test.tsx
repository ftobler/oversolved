/**
 * Page-level proof of the flat Parts list: a placed sub-assembly is one ordinary
 * row, even though the workspace can read the parts inside it, and that row is
 * where a problem inside the sub-assembly shows. The solve hook and the
 * sub-assembly resolver are the real ones; only the worker is scripted.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { forwardRef, useImperativeHandle, type ReactNode } from 'react'
import { waitFor } from '@testing-library/react'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import type { AssemblyBundle } from '@/kernel/assemblyBundle'

const h = vi.hoisted(() => ({
  loadContent: '',
  list: [] as Array<{ uuid: string; name: string; kind?: string; meta?: { rev: number } }>,
  solveAssemblyViaWorker: vi.fn(),
}))

vi.mock('@/adapters/backend', () => ({
  backendBundle: {
    documents: {
      load: vi.fn(async () => ({ content: h.loadContent, name: 'My Assembly' })),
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

// The viewport needs WebGL; the Parts list is what this suite reads.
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

import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { DOCUMENT_KIND_ICONS } from '@/utils/documentKindIcons'
import { iconMaskSrc } from '@/components/shared/iconMask'
import { tick, renderEditor, installSessionFromList } from './AssemblyEditor.harness'

function assemblyText(placed: Array<[handle: string, docId: string]>): string {
  return [
    'kind: assembly',
    'features:',
    ...placed.flatMap(([handle, docId]) => [
      `  - id: f_${handle}`,
      '    kind: part_instance',
      '    instance:',
      `      handle: ${handle}`,
      `      doc_id: ${docId}`,
      '      doc_rev: 1',
      '      transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }',
    ]),
    '',
  ].join('\n')
}

const EMPTY_STATUS: AssemblySolveStatus = {
  verdict: 'none', residualNorm: 0, rank: 0, dof: 0, iters: 0, mates: {}, parts: {},
}

// The worker's part in a child's verdict: a composite's warning lands on the
// instance that carries it. `insideSub` is what the child's own solve reports.
function scriptSolve(insideSub: AssemblySolveStatus['parts'] = {}) {
  h.solveAssemblyViaWorker.mockImplementation(async (docId: string, parts: { handle: string; bundle?: unknown }[]) => {
    const reported = docId === 'asm-sub'
      ? insideSub
      : Object.fromEntries(parts.flatMap(part => {
          const warning = (part.bundle as AssemblyBundle | undefined)?.warning
          return warning === undefined ? [] : [[part.handle, { failed: false, warning }]]
        }))
    return { payload: { transforms: {}, bodies: {}, localAnchors: {}, status: { ...EMPTY_STATUS, parts: reported } } }
  })
}

// Child documents by id; an id with no text cannot be read. The content hashes
// are what lets the resolver see an entry at all.
function installDocs(texts: Record<string, string>) {
  installSessionFromList(h)
  const session = useWorkspaceSessionStore.getState().session!
  const readEntry = vi.fn(async (id: string) => {
    const text = texts[id]
    if (text === undefined) throw new Error('Entry not found')
    return { kind: 'document', name: id, text }
  })
  const listEntries = async () => (await session.listEntries())
    .map(entry => ({ ...entry, contentHash: `hash-${entry.id}` }))
  useWorkspaceSessionStore.setState({
    session: { ...session, listEntries, readEntry } as unknown as typeof session,
  })
}

function partNames(): string[] {
  return [...document.querySelectorAll('[aria-label="Parts"] .feature-name')]
    .map(node => node.textContent ?? '')
}

function gripperRow(): HTMLElement {
  const name = [...document.querySelectorAll('.feature-name')].find(node => node.textContent === 'Gripper')
  if (!name) throw new Error('the sub-assembly has no row')
  return name.closest('.feature-item') as HTMLElement
}

async function renderSolved() {
  renderEditor()
  await waitFor(() => expect(h.solveAssemblyViaWorker.mock.calls.map(call => call[0])).toContain('asm-1'))
  await waitFor(() => expect(partNames()).toContain('Gripper'))
  await tick()
  await tick()
}

beforeEach(() => {
  vi.clearAllMocks()
  h.loadContent = assemblyText([['sub', 'asm-sub'], ['b', 'part-b']])
  h.list = [
    { uuid: 'asm-sub', name: 'Gripper', kind: 'assembly', meta: { rev: 1 } },
    { uuid: 'asm-jaw', name: 'Jaw', kind: 'assembly', meta: { rev: 1 } },
    { uuid: 'part-bolt', name: 'Bolt', kind: 'part', meta: { rev: 1 } },
    { uuid: 'part-b', name: 'Bracket', kind: 'part', meta: { rev: 1 } },
  ]
  scriptSolve()
  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  useAssemblyStore.setState({ undoStack: [], redoStack: [], subject: null, rowSelection: null })
})

describe('a sub-assembly in the Parts list', () => {
  it('is one row with the assembly icon, no expand button and no child names', async () => {
    installDocs({ 'asm-sub': assemblyText([['bolt', 'part-bolt']]) })
    await renderSolved()

    const row = gripperRow()
    expect(iconMaskSrc(row.querySelector('.feature-icon'))).toBe(DOCUMENT_KIND_ICONS.assembly)
    expect(row.querySelector('[aria-expanded]')).toBeNull()
    expect(partNames().filter(name => name === 'Gripper' || name === 'Bracket')).toEqual(['Gripper', 'Bracket'])
    // The solve read the parts inside it; the list still does not name them.
    expect(h.solveAssemblyViaWorker.mock.calls.map(call => call[0])).toContain('asm-sub')
    expect(partNames()).not.toContain('Bolt')
  })

  it('shows an assembly inside it that cannot be read as an error on its own row', async () => {
    installDocs({ 'asm-sub': assemblyText([['jaw', 'asm-jaw']]) })
    await renderSolved()

    const row = gripperRow()
    await waitFor(() => expect(row.querySelector('.row-badge')?.getAttribute('aria-label')).toBe('Error'))
    expect(row.querySelector('.feature-name')!.getAttribute('title')).toBe('cannot read assembly document Jaw')
  })

  it('shows a part inside it that cannot be loaded as a warning on its own row', async () => {
    installDocs({ 'asm-sub': assemblyText([['bolt', 'part-bolt']]) })
    scriptSolve({ bolt: { failed: true, error: 'document is missing' } })
    await renderSolved()

    const row = gripperRow()
    await waitFor(() => expect(row.querySelector('.row-badge')?.getAttribute('aria-label')).toBe('Warning'))
    expect(row.querySelector('.feature-name')!.getAttribute('title')).toBe('part failed: document is missing')
  })
})
