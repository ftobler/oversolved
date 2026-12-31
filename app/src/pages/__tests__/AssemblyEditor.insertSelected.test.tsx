// An inserted part or assembly arrives selected, so it can be dragged by its
// triad straight away. The viewport shell is the real one over a stand-in
// canvas, because the triad it mounts is what the selection is for.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ReactNode } from 'react'
import { screen, fireEvent, act, waitFor } from '@testing-library/react'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'

vi.mock('react-router-dom', () => ({
  useLocation: () => ({ pathname: '/workspaces/ws/entries/test-uuid' }),
  useParams: () => ({ workspaceId: 'ws', entryId: 'test-uuid' }),
  useNavigate: () => vi.fn(),
  useHref: (to: string) => to,
  Link: ({ to, children, ...props }: { to: string; children?: ReactNode }) =>
    <a href={to} {...props}>{children}</a>,
}))

const h = vi.hoisted(() => ({
  loadContent: 'kind: assembly\nfeatures: []',
  list: [] as Array<{ uuid: string; name: string; kind?: string; meta?: { rev: number } }>,
  solveAssemblyViaWorker: vi.fn(),
  addStepPart: vi.fn(),
  addStepAssembly: vi.fn(),
  splitStepViaWorker: vi.fn(),
}))

vi.mock('@/workspace/stepPart', () => ({
  addStepPart: h.addStepPart,
  addStepAssembly: h.addStepAssembly,
  STEP_NO_SOLIDS: 'this STEP file has no solids to split; import it as one part',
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
vi.mock('@/kernel/worker/anchorSolverClient', () => ({
  solveAssemblyViaWorker: h.solveAssemblyViaWorker,
  setRelayHandlers: vi.fn(),
  clearRelayHandlers: vi.fn(),
}))
vi.mock('@/kernel/worker/solverClient', () => ({
  buildBundleViaWorker: vi.fn(),
  exportAssemblyViaWorker: vi.fn(),
  splitStepViaWorker: h.splitStepViaWorker,
}))
vi.mock('@/persistence/previewStore', () => ({
  getPreviewStore: () => ({ put: vi.fn(), get: vi.fn(), remove: vi.fn() }),
}))
vi.mock('@/hooks/usePreview', () => ({ usePreview: () => undefined }))

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children }: { children: ReactNode }) => <>{children}</>,
  useFrame: () => {},
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = {
      camera: {},
      gl: { domElement: document.createElement('canvas') },
      scene: {},
      invalidate: () => {},
      size: { width: 0, height: 0 },
    }
    return selector ? selector(state) : state
  },
}))
vi.mock('@react-three/drei', () => ({ Environment: () => null }))
vi.mock('@/picking/IdPickingDriver', () => ({ default: () => null }))
vi.mock('@/components/Viewport/SceneController', () => ({ default: () => null }))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1 }))
vi.mock('@/components/Viewport/IdDebugOverlay', () => ({ default: () => null }))
vi.mock('@/components/misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => null }))
vi.mock('@/components/Viewport/assembly/AnchorGizmos', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyBuiltin', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPartMesh', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPickLayers', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblySelectionHighlight', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/RollGuideGizmo', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/GizmoPickLayer', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/TriadGizmo', () => ({
  default: ({ origin }: { origin: readonly number[] }) => (
    <div data-testid="triad" data-origin={JSON.stringify(origin)} />
  ),
}))

import { executeCommand } from '@/hooks/commandRegistry'
import { tick, renderEditor, installSessionFromList, insertPart } from './AssemblyEditor.harness'

// One placed part to be selected or edited before the insert.
const ONE_PART = [
  'kind: assembly',
  'features:',
  '  - id: inst_left',
  '    kind: part_instance',
  '    instance:',
  '      handle: left',
  '      doc_id: part-2',
  '      doc_rev: 2',
  '      transform: { tx: 10, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }',
  '',
].join('\n')

const store = () => useAssemblyStore.getState()
const handleOf = (docId: string) => store().instances.find(inst => inst.doc_id === docId)?.handle
const selectedRows = () => [...(store().rowSelection?.ids ?? [])]

function expectSelected(handles: Array<string | undefined>) {
  expect(handles[0]).toBeDefined()
  expect(store().subject).toMatchObject({ kind: 'part', handle: handles[0] })
  expect(store().rowSelection?.kind).toBe('part')
  expect(selectedRows()).toEqual(handles)
}

async function renderLoaded() {
  renderEditor()
  await tick()
  await tick()
}

// The header's import gesture: the hidden file input answers with one file, then
// the mode dialog is confirmed on the named row.
async function importStep(mode: string) {
  const created: HTMLInputElement[] = []
  const realCreate = document.createElement.bind(document)
  const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
    const element = realCreate(tag)
    if (tag === 'input') created.push(element as HTMLInputElement)
    return element
  })
  const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
  fireEvent.click(screen.getByLabelText('Import STEP'))
  const input = created[0]
  const file = { name: 'bracket.step', size: 3, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  await act(async () => { await input.onchange?.(new Event('change')) })
  createSpy.mockRestore()
  clickSpy.mockRestore()
  fireEvent.click(screen.getByLabelText(mode))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import' })) })
  await tick()
}

describe('AssemblyEditor insert selects what it placed', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.loadContent = ONE_PART
    h.list = [
      { uuid: 'part-1', name: 'Bracket', kind: 'part', meta: { rev: 5 } },
      { uuid: 'part-2', name: 'Bolt', kind: 'part', meta: { rev: 2 } },
      { uuid: 'sub', name: 'Stand', kind: 'assembly', meta: { rev: 1 } },
    ]
    h.solveAssemblyViaWorker.mockResolvedValue({ payload: { transforms: {}, bodies: {} } })
    store().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
    store().resetTransientAssemblyState()
    store().selectPart(null)
    useAssemblyStore.setState({ editingSubject: { kind: 'none' } })
    installSessionFromList(h)
  })

  it('selects an inserted part', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    expectSelected([handleOf('part-1')])
  })

  it('selects an inserted assembly', async () => {
    await renderLoaded()
    await insertPart('Stand')
    expectSelected([handleOf('sub')])
  })

  it('replaces the earlier selection with the new part alone', async () => {
    await renderLoaded()
    act(() => { store().selectPart('left') })
    await insertPart('Bracket')
    expectSelected([handleOf('part-1')])
  })

  it('closes an open edit card, keeps its edit as its own undo entry and selects the new part', async () => {
    await renderLoaded()
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    fireEvent.change(screen.getByLabelText('Position X, millimetres'), { target: { value: '7' } })
    await tick()
    await insertPart('Bracket')

    expect(store().editingSubject).toEqual({ kind: 'none' })
    expectSelected([handleOf('part-1')])
    expect(store().undoStack).toHaveLength(2)

    act(() => { executeCommand('undo') })
    await tick()
    expect(store().instances.map(inst => [inst.handle, inst.transform.tx])).toEqual([['left', 7]])
    act(() => { executeCommand('undo') })
    await tick()
    expect(store().instances.map(inst => [inst.handle, inst.transform.tx])).toEqual([['left', 10]])
  })

  it('keeps the old selection when the insert is refused', async () => {
    installSessionFromList(h, { sub: ['asm-1'] })
    await renderLoaded()
    act(() => { store().selectPart('left') })

    // A part the workspace does not hold, then an assembly that contains this one.
    for (const docId of ['ghost', 'sub']) {
      let result: ReturnType<typeof executeCommand> | undefined
      act(() => { result = executeCommand('add_part', { docId, docRev: 1 }) })
      await tick()
      expect(result?.ok).toBe(false)
      expect(store().instances).toHaveLength(1)
      expectSelected(['left'])
    }
  })

  it('one undo removes the part and leaves nothing selected', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    expectSelected([handleOf('part-1')])
    expect(store().undoStack).toHaveLength(1)

    act(() => { executeCommand('undo') })
    await tick()
    expect(store().instances.map(inst => inst.handle)).toEqual(['left'])
    expect(store().subject).toBeNull()
    expect(selectedRows()).toEqual([])
  })

  it('selects a STEP imported as one part', async () => {
    h.addStepPart.mockResolvedValue({ partId: 'step-part', fileId: 'step-file', name: 'Housing', reused: false })
    await renderLoaded()
    act(() => { store().selectPart('left') })
    await importStep('Add as one part')
    expectSelected([handleOf('step-part')])
  })

  it('selects every row of a split STEP import, the first one as the subject', async () => {
    h.splitStepViaWorker.mockResolvedValue({
      solids: [{ bytes: new Uint8Array([1]), volume: 1 }, { bytes: new Uint8Array([2]), volume: 2 }],
      leftovers: 0,
    })
    h.addStepAssembly.mockResolvedValue({
      assemblyId: 'asm-1',
      parts: [
        { id: 'step-1', name: 'Housing_1', fileId: 'file-1' },
        { id: 'step-2', name: 'Housing_2', fileId: 'file-2' },
      ],
      fileIds: ['file-1', 'file-2'],
    })
    await renderLoaded()
    await importStep('Add a part per solid')
    expectSelected([handleOf('step-1'), handleOf('step-2')])
    expect(store().undoStack).toHaveLength(1)
  })

  it('mounts the triad on the inserted part once the solve has delivered it', async () => {
    // Every instance solves to one small triangle at its own seed pose.
    h.solveAssemblyViaWorker.mockImplementation(async () => {
      const instances = store().instances
      return {
        payload: {
          transforms: Object.fromEntries(instances.map(inst => [inst.handle, inst.transform])),
          bodies: Object.fromEntries(instances.map(inst => [inst.handle, [{
            vertices: new Float32Array([0, 0, 0, 3, 0, 0, 0, 3, 0]),
            indices: new Uint32Array([0, 1, 2]),
            faceIdsPerTriangle: new Uint32Array([0]),
            edges: [],
          }]])),
        },
      }
    })
    await renderLoaded()
    expect(screen.queryByTestId('triad')).toBeNull()

    await insertPart('Bracket')
    const triad = await waitFor(() => screen.getByTestId('triad'))
    // The new part drops at the origin and the old one sits at x = 10, so the
    // triad's place says which of the two it is mounted on.
    const [x] = JSON.parse(triad.getAttribute('data-origin')!) as number[]
    expect(x).toBeLessThan(10)
  })
})
