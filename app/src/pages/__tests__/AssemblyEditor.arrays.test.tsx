import { describe, it, expect, vi, beforeEach } from 'vitest'
import { forwardRef, useImperativeHandle, type ReactNode } from 'react'
import { screen, fireEvent, act, waitFor, within } from '@testing-library/react'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { useSectionStore, DEFAULT_SECTION_STATE } from '@/stores/sectionStore'
import type { Transform3D } from '@/types/cad'

const h = vi.hoisted(() => ({
  loadContent: 'kind: assembly\nfeatures: []',
  partContent: 'features: []',
  list: [] as Array<{ uuid: string; name: string; kind?: string; meta?: { rev: number } }>,
  save: vi.fn(),
  previewPut: vi.fn(),
  captureScreenshotForSaving: vi.fn(),
  solveAssemblyViaWorker: vi.fn(),
  setRelayHandlers: vi.fn(),
  clearRelayHandlers: vi.fn(),
  buildBundleViaWorker: vi.fn(),
  exportAssemblyViaWorker: vi.fn(),
  downloadBlob: vi.fn(),
  runAssemblyOperation: vi.fn(),
}))

vi.mock('@/utils/assemblyOperations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/assemblyOperations')>()
  h.runAssemblyOperation.mockImplementation((id, input, host) =>
    actual.runAssemblyOperation(id, input, host))
  return { ...actual, runAssemblyOperation: h.runAssemblyOperation }
})

vi.mock('@/adapters/backend', () => ({
  backendBundle: {
    documents: {
      load: vi.fn(async (id: string) => ({
        content: id === 'asm-1' ? h.loadContent : h.partContent,
        name: 'My Assembly',
      })),
      list: vi.fn(async () => h.list),
      save: h.save,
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
    useImperativeHandle(ref, () => ({
      captureScreenshotForSaving: h.captureScreenshotForSaving,
      partsCentre: () => null,
      shiftToCursor: () => null,
    }))
    return <div data-testid="assembly-viewport" />
  }),
}))
vi.mock('@/kernel/worker/anchorSolverClient', () => ({
  solveAssemblyViaWorker: h.solveAssemblyViaWorker,
  setRelayHandlers: h.setRelayHandlers,
  clearRelayHandlers: h.clearRelayHandlers,
}))
vi.mock('@/kernel/worker/solverClient', () => ({
  buildBundleViaWorker: h.buildBundleViaWorker,
  exportAssemblyViaWorker: h.exportAssemblyViaWorker,
  splitStepViaWorker: vi.fn(),
}))
vi.mock('@/utils/core/downloadBlob', () => ({ downloadBlob: h.downloadBlob }))
vi.mock('@/persistence/previewStore', () => ({
  getPreviewStore: () => ({ put: h.previewPut, get: vi.fn(), remove: vi.fn() }),
}))
vi.mock('@/hooks/usePreview', () => ({ usePreview: () => undefined }))

import { executeCommand } from '@/hooks/commandRegistry'
import { iconMaskSrc } from '@/components/shared/iconMask'
import featureLinearPatternIcon from '@/assets/icons/feature-linear-pattern.svg'
import featureCircularPatternIcon from '@/assets/icons/feature-circular-pattern.svg'
import { tick, renderEditor, installSessionFromList, cardAction } from './AssemblyEditor.harness'

const store = () => useAssemblyStore.getState()
const IDENTITY: Transform3D = { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }
const at = (patch: Partial<Transform3D> = {}): Transform3D => ({ ...IDENTITY, ...patch })

function instanceLines(handle: string, docId: string, rev: number, transform: Transform3D): string[] {
  return [
    `  - id: inst_${handle}`,
    '    kind: part_instance',
    '    instance:',
    `      handle: ${handle}`,
    `      doc_id: ${docId}`,
    `      doc_rev: ${rev}`,
    `      transform: { tx: ${transform.tx}, ty: ${transform.ty}, tz: ${transform.tz}, qx: ${transform.qx}, qy: ${transform.qy}, qz: ${transform.qz}, qw: ${transform.qw} }`,
  ]
}

function assemblyDoc(instances: Array<{ handle: string; docId: string; rev?: number; transform?: Transform3D }>): string {
  const lines = ['kind: assembly', 'features:']
  for (const instance of instances) {
    lines.push(...instanceLines(
      instance.handle,
      instance.docId,
      instance.rev ?? 1,
      instance.transform ?? at(),
    ))
  }
  return `${lines.join('\n')}\n`
}

const numberBox = (label: string) =>
  screen.getByRole('spinbutton', { name: new RegExp(`^${label}`) }) as HTMLInputElement
const confirmButton = () => screen.getByRole('button', { name: 'Confirm' })
const heading = (name: string) => screen.queryByRole('heading', { name })
const cancelDialog = () => {
  const dialog = document.querySelector('.dialog-component') as HTMLElement | null
  if (!dialog) throw new Error('no open dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
}

async function renderLoaded(expectedInstances?: number) {
  renderEditor()
  await waitFor(() => expect(store().doc).not.toBeNull())
  if (expectedInstances !== undefined) {
    await waitFor(() => expect(store().instances).toHaveLength(expectedInstances))
  }
  await waitFor(() => expect(h.solveAssemblyViaWorker).toHaveBeenCalled())
  await tick()
  await tick()
}

function selectPart(handle: string) {
  act(() => { store().selectPart(handle) })
}

function openArray(label: 'Linear array' | 'Circular array') {
  fireEvent.click(screen.getByRole('button', { name: label }))
}

function commit() {
  fireEvent.click(confirmButton())
}

describe('AssemblyEditor part arrays', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.loadContent = 'kind: assembly\nfeatures: []'
    h.list = [
      { uuid: 'part-1', name: 'Bracket', kind: 'part', meta: { rev: 5 } },
      { uuid: 'part-2', name: 'Bolt', kind: 'part', meta: { rev: 2 } },
    ]
    h.solveAssemblyViaWorker.mockResolvedValue({ payload: { transforms: {}, bodies: {} } })
    h.save.mockResolvedValue(undefined)
    h.previewPut.mockResolvedValue(undefined)
    h.captureScreenshotForSaving.mockResolvedValue('data:image/png;base64,QVNN')
    store().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
    store().selectPart(null)
    store().selectMate(null)
    store().closeContextMenu()
    store().setActiveMateField(null)
    useAssemblyStore.setState({ editingSubject: { kind: 'none' }, undoStack: [], redoStack: [] })
    useSectionStore.setState({ ...DEFAULT_SECTION_STATE })
    installSessionFromList(h)
  })

  it('puts Linear array and Circular array after Insert part with the part editor pattern icons', async () => {
    await renderLoaded(0)
    const linear = screen.getByRole('button', { name: 'Linear array' })
    const circular = screen.getByRole('button', { name: 'Circular array' })
    expect(linear.getAttribute('title')).toBe('Linear array')
    expect(circular.getAttribute('title')).toBe('Circular array')
    expect(iconMaskSrc(linear.querySelector('.icon'))).toBe(featureLinearPatternIcon)
    expect(iconMaskSrc(circular.querySelector('.icon'))).toBe(featureCircularPatternIcon)
    const names = [...document.querySelectorAll('.editor-toolbar .editor-btn')]
      .map(button => button.getAttribute('aria-label') ?? button.getAttribute('title'))
    const insert = names.indexOf('Insert part')
    expect(names.slice(insert, insert + 3)).toEqual(['Insert part', 'Linear array', 'Circular array'])
  })

  it('refuses with the toast and opens no dialog when nothing is selected', async () => {
    await renderLoaded(0)
    openArray('Linear array')
    expect(await screen.findByRole('alert')).toHaveTextContent('Select a part to array first.')
    expect(heading('Linear array')).toBeNull()
    expect(store().undoStack).toHaveLength(0)
  })

  it('refuses with the toast when a mate is selected instead of a part', async () => {
    await renderLoaded(0)
    act(() => { store().selectMate('mate-1') })
    openArray('Circular array')
    expect(await screen.findByRole('alert')).toHaveTextContent('Select a part to array first.')
    expect(heading('Circular array')).toBeNull()
  })

  it('arrays one selected part linearly, keeps the original, selects copies and undoes in one step', async () => {
    h.loadContent = assemblyDoc([{ handle: 'left', docId: 'part-1', rev: 5, transform: at({ tx: 10 }) }])
    await renderLoaded(1)
    selectPart('left')
    openArray('Linear array')
    expect(heading('Linear array')).not.toBeNull()
    fireEvent.change(numberBox('Count'), { target: { value: '3' } })
    fireEvent.change(numberBox('Pitch'), { target: { value: '20' } })
    commit()
    await tick()

    const instances = store().instances
    expect(instances).toHaveLength(3)
    expect(instances[0].handle).toBe('left')
    expect(instances[0].transform.tx).toBe(10)
    const copies = instances.slice(1)
    expect(copies.map(instance => instance.doc_id)).toEqual(['part-1', 'part-1'])
    expect(copies.map(instance => instance.doc_rev)).toEqual([5, 5])
    expect(copies.map(instance => instance.transform.tx)).toEqual([30, 50])
    for (const copy of copies) expect(copy.fixed).not.toBe(true)

    expect([...(store().rowSelection?.ids ?? [])].sort())
      .toEqual(copies.map(instance => instance.handle).sort())
    expect(store().subject).toEqual({ kind: 'part', handle: copies[0].handle, from: 'tree' })
    expect(store().undoStack).toHaveLength(1)
    expect(store().undoStack[0].label).toBe('Add part')

    act(() => { executeCommand('undo') })
    await tick()
    expect(store().instances).toHaveLength(1)
    expect(store().instances[0].handle).toBe('left')
    act(() => { executeCommand('redo') })
    await tick()
    expect(store().instances).toHaveLength(3)
  })

  it('uses the single add_part path for one copy and the add_parts batch for many', async () => {
    h.loadContent = assemblyDoc([{ handle: 'left', docId: 'part-1', rev: 5, transform: at({ tx: 0 }) }])
    await renderLoaded(1)
    selectPart('left')
    openArray('Linear array')
    commit()
    await tick()
    expect(store().instances).toHaveLength(2)
    expect(store().instances[1].transform.tx).toBe(20)
    expect(store().undoStack).toHaveLength(1)
    expect(h.runAssemblyOperation.mock.calls.map(call => call[0])).toEqual(['add_part'])

    act(() => { executeCommand('undo') })
    await tick()
    h.runAssemblyOperation.mockClear()
    selectPart('left')
    openArray('Linear array')
    fireEvent.change(numberBox('Count'), { target: { value: '3' } })
    commit()
    await tick()
    expect(store().instances).toHaveLength(3)
    expect(store().undoStack).toHaveLength(1)
    expect(h.runAssemblyOperation.mock.calls.map(call => call[0])).toEqual(['add_parts'])
  })

  it('arrays multi-selected parts as a rigid group in document order', async () => {
    h.loadContent = assemblyDoc([
      { handle: 'a', docId: 'part-1', rev: 5, transform: at({ tx: 0 }) },
      { handle: 'b', docId: 'part-2', rev: 2, transform: at({ tx: 100 }) },
    ])
    await renderLoaded(2)
    act(() => { store().selectPartRows(['b', 'a']) })
    openArray('Linear array')
    commit()
    await tick()
    const copies = store().instances.slice(2)
    expect(copies.map(instance => instance.doc_id)).toEqual(['part-1', 'part-2'])
    expect(copies.map(instance => instance.transform.tx)).toEqual([20, 120])
    expect(store().instances.map(instance => instance.handle).slice(0, 2)).toEqual(['a', 'b'])
  })

  it('copies no mates and keeps the mate in the document', async () => {
    h.loadContent = assemblyDoc([{ handle: 'left', docId: 'part-1', rev: 5 }])
    await renderLoaded(1)
    act(() => { executeCommand('insert_mate_fixed') })
    await tick()
    expect(store().mates).toHaveLength(1)
    selectPart('left')
    openArray('Linear array')
    commit()
    await tick()
    expect(store().instances).toHaveLength(2)
    expect(store().mates).toHaveLength(1)
  })

  it('uses the stored seed pose when no settled pose exists', async () => {
    h.loadContent = assemblyDoc([{ handle: 'left', docId: 'part-1', rev: 5, transform: at({ tx: 10 }) }])
    await renderLoaded(1)
    selectPart('left')
    openArray('Linear array')
    commit()
    await tick()
    expect(store().instances[1].transform.tx).toBe(30)
  })

  it('copies the settled pose when it differs from the seed', async () => {
    h.loadContent = assemblyDoc([{ handle: 'left', docId: 'part-1', rev: 5, transform: at({ tx: 10 }) }])
    h.solveAssemblyViaWorker.mockResolvedValue({
      payload: { transforms: { left: at({ tx: 30 }) }, bodies: {} },
    })
    await renderLoaded(1)
    await waitFor(() => expect(store().transforms.left?.tx).toBe(30))
    selectPart('left')
    openArray('Linear array')
    commit()
    await tick()
    expect(store().instances[1].transform.tx).toBe(50)
  })

  it('copies a sub-assembly source as another sub-assembly instance', async () => {
    h.list = [{ uuid: 'sub', name: 'Gearbox', kind: 'assembly', meta: { rev: 1 } }]
    h.loadContent = assemblyDoc([{ handle: 'gear', docId: 'sub', rev: 1 }])
    await renderLoaded(1)
    selectPart('gear')
    openArray('Linear array')
    commit()
    await tick()
    expect(store().instances).toHaveLength(2)
    expect(store().instances[1].doc_id).toBe('sub')
    expect(store().instances[1].doc_rev).toBe(1)
  })

  it('places circular copies around Y by angle and orientation, and invert reverses them', async () => {
    h.loadContent = assemblyDoc([{ handle: 'left', docId: 'part-1', rev: 5, transform: at({ tx: 10 }) }])
    await renderLoaded(1)
    selectPart('left')
    openArray('Circular array')
    commit()
    await tick()
    const copies = store().instances.slice(1)
    expect(copies).toHaveLength(3)
    expect(copies[0].transform.tx).toBeCloseTo(0, 6)
    expect(copies[0].transform.tz).toBeCloseTo(-10, 6)
    expect(copies[1].transform.tx).toBeCloseTo(-10, 6)
    expect(copies[1].transform.tz).toBeCloseTo(0, 6)
    expect(copies[2].transform.tx).toBeCloseTo(0, 6)
    expect(copies[2].transform.tz).toBeCloseTo(10, 6)
    // The source orientation turns with the copy: 90 deg about Y maps local +X onto -Z.
    const q = copies[0].transform
    expect(q.qy).toBeCloseTo(Math.SQRT1_2, 6)
    expect(q.qw).toBeCloseTo(Math.SQRT1_2, 6)

    act(() => { executeCommand('undo') })
    await tick()
    selectPart('left')
    openArray('Circular array')
    fireEvent.click(screen.getByRole('switch', { name: 'Invert axis' }))
    commit()
    await tick()
    const inverted = store().instances[1]
    expect(inverted.transform.tx).toBeCloseTo(0, 6)
    expect(inverted.transform.tz).toBeCloseTo(10, 6)
  })

  it('places circular copies around another axis through the origin', async () => {
    h.loadContent = assemblyDoc([{ handle: 'left', docId: 'part-1', rev: 5, transform: at({ ty: 10 }) }])
    await renderLoaded(1)
    selectPart('left')
    openArray('Circular array')
    fireEvent.change(numberBox('Count'), { target: { value: '2' } })
    fireEvent.change(numberBox('Angle'), { target: { value: '90' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Equal spacing' }))
    fireEvent.click(screen.getByRole('button', { name: 'X' }))
    commit()
    await tick()
    expect(store().instances[1].transform.ty).toBeCloseTo(0, 6)
    expect(store().instances[1].transform.tz).toBeCloseTo(10, 6)
  })

  it('Cancel and Escape write no history and leave an open instance edit session intact', async () => {
    h.loadContent = assemblyDoc([{ handle: 'left', docId: 'part-1', rev: 5, transform: at({ tx: 10 }) }])
    await renderLoaded(1)
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    fireEvent.change(screen.getByLabelText('Position X, millimetres'), { target: { value: '25' } })
    await tick()
    expect(store().editingSubject).toEqual({ kind: 'instance', handle: 'left' })
    expect(store().undoStack).toHaveLength(0)

    openArray('Linear array')
    expect(heading('Linear array')).not.toBeNull()
    cancelDialog()
    expect(heading('Linear array')).toBeNull()
    expect(store().editingSubject).toEqual({ kind: 'instance', handle: 'left' })
    expect(store().undoStack).toHaveLength(0)
    expect(store().instances[0].transform.tx).toBe(25)

    openArray('Linear array')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(heading('Linear array')).toBeNull()
    expect(store().editingSubject).toEqual({ kind: 'instance', handle: 'left' })
    expect(store().undoStack).toHaveLength(0)
  })

  it('leaves an open mate editor intact through Cancel', async () => {
    h.loadContent = assemblyDoc([{ handle: 'left', docId: 'part-1', rev: 5 }])
    await renderLoaded(1)
    act(() => { executeCommand('insert_mate_fixed') })
    await tick()
    const mateId = store().mates[0].id
    expect(store().editingSubject).toEqual({ kind: 'mate', id: mateId })
    selectPart('left')
    openArray('Linear array')
    cancelDialog()
    expect(store().editingSubject).toEqual({ kind: 'mate', id: mateId })
    expect(store().activeMateField?.featureId).toBe(mateId)
  })

  it('Confirm closes an open editor through insertParts', async () => {
    h.loadContent = assemblyDoc([{ handle: 'left', docId: 'part-1', rev: 5 }])
    await renderLoaded(1)
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    expect(store().editingSubject.kind).toBe('instance')
    selectPart('left')
    openArray('Linear array')
    commit()
    await tick()
    expect(store().editingSubject).toEqual({ kind: 'none' })
    expect(store().instances).toHaveLength(2)
    expect(store().undoStack).toHaveLength(1)
  })

  it('toasts and writes no history when a source was removed before confirm', async () => {
    h.loadContent = assemblyDoc([{ handle: 'left', docId: 'part-1', rev: 5 }])
    await renderLoaded(1)
    selectPart('left')
    openArray('Linear array')
    act(() => { executeCommand('delete_part', 'left') })
    await tick()
    expect(store().instances).toHaveLength(0)
    expect(store().undoStack).toHaveLength(1)
    commit()
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer in the assembly')
    expect(store().instances).toHaveLength(0)
    expect(store().undoStack).toHaveLength(1)
  })

  it('toasts and writes no history when a source document is no longer live', async () => {
    h.list = [{ uuid: 'part-2', name: 'Bolt', kind: 'part', meta: { rev: 2 } }]
    h.loadContent = assemblyDoc([{ handle: 'left', docId: 'part-1', rev: 5 }])
    await renderLoaded(1)
    selectPart('left')
    openArray('Linear array')
    commit()
    expect(await screen.findByRole('alert')).toHaveTextContent('Part is not a live entry in this workspace')
    expect(store().instances).toHaveLength(1)
    expect(store().undoStack).toHaveLength(0)
  })

  it('toasts and writes no history when the late operation preflight refuses', async () => {
    h.list = [{ uuid: 'free', name: 'Gearbox', kind: 'assembly', meta: { rev: 1 } }]
    h.loadContent = assemblyDoc([{ handle: 'left', docId: 'free', rev: 1 }])
    installSessionFromList(h, { free: ['asm-1'] })
    await renderLoaded(1)
    selectPart('left')
    openArray('Linear array')
    commit()
    expect(await screen.findByRole('alert')).toHaveTextContent(/circular assembly/i)
    expect(store().instances).toHaveLength(1)
    expect(store().undoStack).toHaveLength(0)
  })

  it('leaves a visible card click path untouched while the dialog cancels', async () => {
    h.loadContent = assemblyDoc([{ handle: 'left', docId: 'part-1', rev: 5 }])
    await renderLoaded(1)
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    await tick()
    openArray('Linear array')
    cancelDialog()
    await tick()
    expect(cardAction('OK')).toBeTruthy()
    expect(store().editingSubject.kind).toBe('instance')
  })
})
