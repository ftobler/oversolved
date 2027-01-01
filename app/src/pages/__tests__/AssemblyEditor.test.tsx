import { describe, it, expect, vi, beforeEach } from 'vitest'
import { forwardRef, useImperativeHandle, type ReactNode } from 'react'
import { screen, fireEvent, act, waitFor, within } from '@testing-library/react'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { DEFAULT_SECTION_STATE, useSectionStore } from '@/stores/sectionStore'

const navigateSpy = vi.fn()
vi.mock('react-router-dom', () => ({
  // AppHeader reads the path to decide whether its burger navigates or opens
  // the about notice; these assembly routes are never the documents overview.
  useLocation: () => ({ pathname: '/workspaces/ws/entries/test-uuid' }),
  // The breadcrumb reads the route's workspace to build its trail.
  useParams: () => ({ workspaceId: 'ws', entryId: 'test-uuid' }),
  useNavigate: () => navigateSpy,
  // A stand-in basename, so a new tab that skips the router and opens a
  // root-absolute URL fails the open-in-new-tab test instead of passing it.
  useHref: (to: string) => `/base${to}`,
  // AppHeader (rendered via AssemblyToolbar) navigates with <Link>; a plain
  // anchor is enough for these tests, which assert on useNavigate instead.
  Link: ({ to, children, ...props }: { to: string; children?: ReactNode }) =>
    <a href={to} {...props}>{children}</a>,
}))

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
  addStepPart: vi.fn(),
  addStepAssembly: vi.fn(),
  splitStepViaWorker: vi.fn(),
}))

// The import gesture's workspace write is the store's, covered by its own
// suite; here it only has to hand back registered part ids.
vi.mock('@/workspace/stepPart', () => ({
  addStepPart: h.addStepPart,
  addStepAssembly: h.addStepAssembly,
  STEP_NO_SOLIDS: 'this STEP file has no solids to split; import it as one part',
}))

vi.mock('@/adapters/backend', () => ({
  backendBundle: {
    documents: {
      // The assembly export loads its referenced PartDocs through the same store,
      // so `load` has to answer per document id, not with one canned content.
      load: vi.fn(async (id: string) => ({
        content: id === 'asm-1' ? h.loadContent : h.partContent,
        name: 'My Assembly',
      })),
      list: vi.fn(async () => h.list),
      save: h.save,
      // The picker's tile preview asks the store for a thumbnail URL.
      thumbnailUrl: () => null,
    },
    cloudDocuments: null,
  },
}))

// The viewport needs WebGL; its logic is covered viewport-free (assemblyRender,
// assemblyPointer). The page's job here is to mount it and drive the solve. The
// mock forwards a ref exposing the thumbnail capturer, so the save path can be
// asserted end to end without a GL context.
vi.mock('@/components/Viewport/AssemblyViewport', () => ({
  default: forwardRef(({ readout }: { readout?: ReactNode }, ref) => {
    useImperativeHandle(ref, () => ({
      captureScreenshotForSaving: h.captureScreenshotForSaving,
      // The cursor is not over the canvas: a paste keeps the clip's own poses.
      shiftToCursor: () => null,
    }))
    return <div data-testid="assembly-viewport">{readout}</div>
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
  splitStepViaWorker: h.splitStepViaWorker,
}))
vi.mock('@/utils/core/downloadBlob', () => ({ downloadBlob: h.downloadBlob }))
vi.mock('@/persistence/previewStore', () => ({
  getPreviewStore: () => ({ put: h.previewPut, get: vi.fn(), remove: vi.fn() }),
}))
vi.mock('@/hooks/usePreview', () => ({ usePreview: () => undefined }))

import { executeCommand, setEditorCommandRegistry } from '@/hooks/commandRegistry'
import { CommandRegistry, objectParams, Field } from '@/utils/core/commandSpec'
import { errorResult } from '@/session/result'
import { assemblyContext } from './commandFixtures'
import type { AssemblyCommandContext } from '@/session/assemblyCommandSpecs'
import { useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import type { WorkspaceSession } from '@/workspace/session'
import type { EntryMeta } from '@/workspace/types'
import { useEditorModeStore } from '@/stores/editorModeStore'
import { backendBundle } from '@/adapters/backend'
import { MAX_STEP_IMPORT_BYTES } from '@/persistence/stepImport'
import { findMate } from '@/utils/assemblyMutations'
import { serializeAssemblyClip } from '@/utils/clipboard/assemblyClipboard'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import { tick, renderEditor, installSessionFromList, insertPart, insertFreePart, pickerItem, rowAction, cardAction } from './AssemblyEditor.harness'
import { ToastProvider } from '@/contexts/ToastContext'

const SECTION_TICK = 'Keep the section and hide its controls'

// A document a partial import leaves behind: the instance names a part the
// workspace does not hold, which is the state the picker exists to repair.
const DANGLING_ASSEMBLY = [
  'kind: assembly',
  'features:',
  '  - id: inst_left',
  '    kind: part_instance',
  '    instance:',
  '      handle: left',
  '      doc_id: ghost',
  '      doc_rev: 3',
  '      transform: { tx: 10, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }',
  '',
].join('\n')

const BRACKET: EntryMeta = {
  id: 'part-1', path: 'documents/Bracket.yaml', kind: 'document', name: 'Bracket', docKind: 'part', rev: 5,
}
const BOLT: EntryMeta = {
  id: 'part-2', path: 'documents/Bolt.yaml', kind: 'document', name: 'Bolt', docKind: 'part', rev: 2,
}

// A workspace session whose list read the test can hold open. The gates are a
// bag, not a per-caller queue: the assembly solve reads the same session for its
// hash index, and every held read may be released or failed together.
function gatedSession(initial: EntryMeta[]) {
  let current = initial
  let gated = false
  const gates: Array<{ resolve: (value: EntryMeta[]) => void; reject: (error: unknown) => void }> = []
  useWorkspaceSessionStore.setState({
    session: {
      workspace: 'asm-1',
      listEntries: () => {
        if (!gated) return Promise.resolve(current)
        return new Promise<EntryMeta[]>((resolve, reject) => { gates.push({ resolve, reject }) })
      },
      readEntry: vi.fn(),
      writeEntry: vi.fn(),
      resolveFile: vi.fn(),
      referencesOf: vi.fn(),
      referenceEdges: vi.fn(async () => ({})),
      savedRevs: async () => new Map(),
    } as unknown as WorkspaceSession,
  })
  return {
    hold(next?: EntryMeta[]) { if (next) current = next; gated = true },
    release(next?: EntryMeta[]) { if (next) current = next; gated = false },
    held() { return gates.length },
    resolveHeld(next: EntryMeta[]) {
      current = next
      for (const gate of gates.splice(0)) gate.resolve(next)
    },
    rejectHeld(error: unknown) {
      for (const gate of gates.splice(0)) gate.reject(error)
    },
  }
}

const fixedFlags = () => useAssemblyStore.getState().instances.map(inst => inst.fixed === true)

describe('AssemblyEditor (Stage 6b)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.loadContent = 'kind: assembly\nfeatures: []'
    h.list = [
      { uuid: 'part-1', name: 'Bracket', kind: 'part', meta: { rev: 5 } },
      { uuid: 'part-2', name: 'Bolt', kind: 'part', meta: { rev: 2 } },
    ]
    h.solveAssemblyViaWorker.mockResolvedValue({
      payload: { transforms: {}, bodies: {} },
    })
    h.save.mockResolvedValue(undefined)
    h.previewPut.mockResolvedValue(undefined)
    h.captureScreenshotForSaving.mockResolvedValue('data:image/png;base64,QVNN')
    useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
    useAssemblyStore.getState().selectPart(null)
    useAssemblyStore.getState().closeContextMenu()
    useAssemblyStore.getState().setActiveMateField(null)
    useAssemblyStore.getState().selectMate(null)
    useAssemblyStore.setState({ editingSubject: { kind: 'none' } })
    useSectionStore.setState({ ...DEFAULT_SECTION_STATE })
    installSessionFromList(h)
  })

  async function renderLoaded() {
    renderEditor()
    await tick()
    await tick()
  }

  it('starts empty and shows the insert affordance', async () => {
    await renderLoaded()
    expect(screen.queryByText(/Empty assembly/)).toBeNull()
    expect(screen.getByLabelText('Insert part')).toBeTruthy()
  })

  it('captures a viewport thumbnail into the preview store and saves the content', async () => {
    await renderLoaded()
    fireEvent.click(screen.getByLabelText('Save'))
    await waitFor(() => expect(h.save).toHaveBeenCalledTimes(1))
    expect(h.captureScreenshotForSaving).toHaveBeenCalled()
    const [savedUuid, body] = h.save.mock.calls[0]
    expect(savedUuid).toBe('asm-1')
    expect(body).toEqual({ content: expect.any(String) })
    // saveDoc strips the data: prefix; the preview lives off the record now.
    expect(h.previewPut).toHaveBeenCalledWith('asm-1', 'asm-1', 'QVNN')
  }, 10000)

  it('mounts the assembly viewport and solves once on load', async () => {
    await renderLoaded()
    expect(screen.getByTestId('assembly-viewport')).toBeTruthy()
    // Parts only exist after a solve, so the load must ask for one.
    await waitFor(() => expect(h.solveAssemblyViaWorker).toHaveBeenCalledTimes(1))
  })

  // The store is module-level: without this reset, the very first render of the
  // NEXT assembly (a different uuid mounted in this store's place) would paint
  // this assembly's leftover bodies/transforms until its own first solve lands.
  it('unmounting resets the solved scene to default, not just the transient interaction state', async () => {
    h.solveAssemblyViaWorker.mockResolvedValue({
      payload: {
        transforms: { hA: { tx: 5, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 } },
        bodies: {
          hA: [{
            vertices: new Float32Array([0, 0, 0]),
            indices: new Uint32Array([0]),
            faceIdsPerTriangle: new Uint32Array([0]),
            edges: [],
          }],
        },
      },
    })
    const first = renderEditor()
    await tick()
    await tick()
    await insertPart('Bracket')
    await waitFor(() => expect(Object.keys(useAssemblyStore.getState().parts).length).toBeGreaterThan(0))
    expect(useAssemblyStore.getState().doc).not.toBeNull()
    expect(useAssemblyStore.getState().instances).toHaveLength(1)

    first.unmount()

    const store = useAssemblyStore.getState()
    expect(store.doc).toBeNull()
    expect(store.instances).toEqual([])
    expect(store.mates).toEqual([])
    expect(store.parts).toEqual({})
    expect(store.transforms).toEqual({})
    expect(store.solveStatus).toBeNull()
    expect(store.edgeCurves).toEqual({})
    expect(store.localAnchors).toEqual({})
    expect(store.pickGeometry).toEqual([])
    expect(store.entityMateRefs).toEqual({})
  })

  it('inserting a part re-solves so its bodies enter the scene', async () => {
    await renderLoaded()
    await waitFor(() => expect(h.solveAssemblyViaWorker).toHaveBeenCalledTimes(1))
    await insertPart('Bracket')
    await waitFor(() => expect(h.solveAssemblyViaWorker).toHaveBeenCalledTimes(2))
  })

  it('shows a solve failure as an error toast and withdraws it when a later solve succeeds', async () => {
    h.solveAssemblyViaWorker.mockRejectedValueOnce(new Error('mates broke'))
    await renderLoaded()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Solver error: mates broke')

    await insertPart('Bracket')
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('inserts a part created after the editor mounted', async () => {
    h.list = [{ uuid: 'part-1', name: 'Bracket', kind: 'part', meta: { rev: 5 } }]
    await renderLoaded()
    h.list = [
      { uuid: 'part-1', name: 'Bracket', kind: 'part', meta: { rev: 5 } },
      { uuid: 'part-2', name: 'Bolt', kind: 'part', meta: { rev: 2 } },
    ]
    await insertPart('Bolt')
    expect(useAssemblyStore.getState().instances.map(inst => inst.doc_id)).toEqual(['part-2'])
  })

  // Opening the picker asks for a fresh list while the mount's read may still
  // be in flight. An older answer landing last must not replace the newer list
  // (or the guard set): that is the same stale-list mismatch as above, just
  // decided by response order instead of by mount time.
  it('ignores an older list read that lands after a newer one', async () => {
    const pending: Array<(value: EntryMeta[]) => void> = []
    useWorkspaceSessionStore.setState({
      session: {
        workspace: 'asm-1',
        listEntries: () => new Promise<EntryMeta[]>(resolve => { pending.push(resolve) }),
        readEntry: vi.fn(),
        writeEntry: vi.fn(),
        resolveFile: vi.fn(),
        referencesOf: vi.fn(),
        referenceEdges: vi.fn(async () => ({})),
        savedRevs: async () => new Map(),
      } as unknown as WorkspaceSession,
    })
    renderEditor()
    await tick()

    act(() => { executeCommand('insert_part_instance') })
    await waitFor(() => expect(pending.length).toBeGreaterThanOrEqual(2))
    // The newest request is the picker's open, however many mount reads ran.
    const newest = pending[pending.length - 1]
    const older = pending[0]

    // The newer read (the picker's open) lands first, with both parts.
    await act(async () => { newest([BRACKET, BOLT]) })
    await waitFor(() => expect(pickerItem('Bolt')).toBeTruthy())
    // The older read then answers without Bolt. It must be dropped.
    await act(async () => { older([BRACKET]) })

    expect(pickerItem('Bolt')).toBeTruthy()
    fireEvent.click(pickerItem('Bolt')!)
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }))
    await tick()
    expect(useAssemblyStore.getState().instances.map(inst => inst.doc_id)).toEqual(['part-2'])
  })

  // The open refresh is a pending answer, not an empty one. Until it lands, the
  // previous rows must not be offered: a part deleted since the mount read
  // would otherwise be inserted against the same stale guard set.
  it('holds the previous rows back while the open refresh is pending', async () => {
    const session = gatedSession([BRACKET, BOLT])
    renderEditor()
    await tick()
    await tick()

    session.hold([BRACKET])
    act(() => { executeCommand('insert_part_instance') })
    await waitFor(() => expect(session.held()).toBeGreaterThan(0))

    expect(await screen.findByText('Loading...')).toBeTruthy()
    expect(screen.queryByText('Bracket')).toBeNull()
    expect(screen.queryByText('Bolt')).toBeNull()
    expect(screen.getByRole('button', { name: 'Insert' })).toBeDisabled()

    await act(async () => { session.resolveHeld([BRACKET]) })
    await waitFor(() => expect(pickerItem('Bracket')).toBeTruthy())
    expect(screen.queryByText('Bolt')).toBeNull()
  })

  // A failed read is visible, keeps the last good rows on screen, and refuses to
  // confirm (the list vouching for those rows is the thing that failed). Opening
  // again retries, clears the message and lands the current rows.
  it('shows a failed refresh above the old rows and clears it on a retry', async () => {
    const session = gatedSession([BRACKET, BOLT])
    renderEditor()
    await tick()
    await tick()

    session.hold()
    act(() => { executeCommand('insert_part_instance') })
    await waitFor(() => expect(session.held()).toBeGreaterThan(0))
    await act(async () => { session.rejectHeld(new Error('workspace is busy')) })

    await waitFor(() => expect(screen.getByText('workspace is busy')).toBeTruthy())
    // The rows are still readable, but nothing can be confirmed from them.
    fireEvent.click(pickerItem('Bolt')!)
    expect(screen.getByRole('button', { name: 'Insert' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    session.release([BRACKET])
    act(() => { executeCommand('insert_part_instance') })
    await waitFor(() => expect(screen.queryByText('workspace is busy')).toBeNull())
    await waitFor(() => expect(pickerItem('Bracket')).toBeTruthy())
    expect(screen.queryByText('Bolt')).toBeNull()
  })

  // Double-clicking is the other confirm gesture: a real double click is two
  // click events and then dblclick. Only the dblclick may insert, and it must
  // land exactly one instance.
  it('adds exactly one instance when a tile is double-clicked', async () => {
    await renderLoaded()
    act(() => { executeCommand('insert_part_instance') })
    await waitFor(() => expect(pickerItem('Bracket')).toBeTruthy())
    const tile = pickerItem('Bracket')!
    fireEvent.click(tile)
    fireEvent.click(tile)
    fireEvent.doubleClick(tile)
    await tick()
    expect(useAssemblyStore.getState().instances.map(inst => inst.doc_id)).toEqual(['part-1'])
  })

  // A refused insert used to throw inside the click handler and disappear into
  // a console error: the dialog stayed up and nothing said why. Whatever the
  // command refuses with must reach the banner.
  it('shows the refusal message when the add_part command fails', async () => {
    await renderLoaded()
    act(() => { executeCommand('insert_part_instance') })
    await waitFor(() => expect(pickerItem('Bracket')).toBeTruthy())
    fireEvent.click(pickerItem('Bracket')!)

    // Swap only add_part; the dialog is already open and the Insert click is
    // what resolves the registry, so no other command needs registering.
    const refusing = new CommandRegistry<AssemblyCommandContext>(() => assemblyContext())
    refusing.register({
      id: 'add_part',
      label: 'Add part',
      params: objectParams({ docId: Field.string(), docRev: Field.number() }),
      enabled: () => true,
      run: () => errorResult('refused', 'Part is not a live entry in this workspace'),
      undoable: true,
    })
    act(() => { setEditorCommandRegistry('assembly', refusing) })

    fireEvent.click(screen.getByRole('button', { name: 'Insert' }))
    await tick()
    expect(screen.getByText(/Part is not a live entry in this workspace/)).toBeTruthy()
    expect(useAssemblyStore.getState().instances).toHaveLength(0)
  })

  // A sub-assembly is a directory row, so the picker grows an Assemblies group.
  // An assembly that already contains this one can never be placed inside it:
  // it stays listed so the user can read the cycle path, but it cannot be
  // selected or inserted.
  it('lists assemblies in their own group and disables a cycle with its path', async () => {
    h.list = [
      { uuid: 'part-1', name: 'Bracket', kind: 'part', meta: { rev: 5 } },
      { uuid: 'sub', name: 'Gripper', kind: 'assembly', meta: { rev: 1 } },
      { uuid: 'free', name: 'Stand', kind: 'assembly', meta: { rev: 1 } },
    ]
    // Gripper already contains this assembly, so the reverse placement cycles.
    installSessionFromList(h, { sub: ['asm-1'] })
    await renderLoaded()

    act(() => { executeCommand('insert_part_instance') })
    await waitFor(() => expect(pickerItem('Gripper')).toBeTruthy())

    expect(screen.getByLabelText('Assemblies')).toBeTruthy()
    const gripper = pickerItem('Gripper')!.closest('button')!
    expect(gripper).toBeDisabled()
    expect(gripper.getAttribute('title')).toBe(
      'Adding Gripper would make a circular assembly: Gripper > this assembly',
    )

    // A legal assembly is still pickable and lands as an ordinary instance.
    const stand = pickerItem('Stand')!.closest('button')!
    expect(stand).not.toBeDisabled()
    fireEvent.click(stand)
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }))
    await tick()
    expect(useAssemblyStore.getState().instances.map(inst => inst.doc_id)).toEqual(['free'])
  })

  it('deleting the selected instance clears the selection', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    const handle = useAssemblyStore.getState().instances[0].handle
    useAssemblyStore.getState().selectPart(handle)

    fireEvent.click(screen.getByLabelText('Part options'))
    fireEvent.click(screen.getByText('Delete'))
    await tick()
    await tick()  // let the delete's re-solve settle

    expect(useAssemblyStore.getState().subject).toBeNull()
    expect(useAssemblyStore.getState().instances).toHaveLength(0)
  })

  it('insert_part_instance command appends an instance shown in the tree', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    // Tree lists the instance by the part document's name, not its uuid.
    await waitFor(() => expect(screen.getByText('Bracket')).toBeTruthy())
    const instances = useAssemblyStore.getState().instances
    expect(instances).toHaveLength(1)
    expect(instances[0].doc_id).toBe('part-1')
    expect(instances[0].doc_rev).toBe(5)
  })

  // A missing doc is the one case where opening the editor goes straight to the
  // picker: the card's other controls cannot repair a dangling reference.
  it('opens Replace part as soon as a dangling instance editor opens', async () => {
    h.loadContent = DANGLING_ASSEMBLY
    await renderLoaded()
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    await waitFor(() => expect(pickerItem('Bracket')).toBeTruthy())

    expect(screen.getByRole('heading', { name: 'Replace part' })).toBeTruthy()
    expect(screen.getByLabelText(/Part document/)).toHaveTextContent('Missing part')
    expect(document.querySelector('.card-header-title')!.textContent).toBe('Missing part')
    // The assembly itself is in the workspace list but is not rebindable.
    expect(pickerItem('My Assembly')).toBeUndefined()
  })

  // The repair for a partial import: the instance names a part the workspace
  // does not hold, so the picker offers the live parts (minus the assembly) and
  // a pick dispatches set_part_doc with the instance handle and that doc id.
  it('rebinds a dangling instance from the picker and undo restores the old doc_id', async () => {
    h.loadContent = DANGLING_ASSEMBLY
    h.list = [
      { uuid: 'part-1', name: 'Bracket', kind: 'part', meta: { rev: 5 } },
      { uuid: 'part-2', name: 'Bolt', kind: 'part', meta: { rev: 2 } },
      // The assembly itself is in the workspace list but is not insertable or
      // rebindable, so it must not be an option.
      { uuid: 'asm-1', name: 'My Assembly', kind: 'assembly' },
    ]
    await renderLoaded()
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    await waitFor(() => expect(pickerItem('Bracket')).toBeTruthy())

    fireEvent.click(pickerItem('Bracket')!)
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }))
    await tick()
    expect(screen.queryByRole('heading', { name: 'Replace part' })).toBeNull()
    expect(useAssemblyStore.getState().instances[0].doc_id).toBe('part-1')
    // The pick folds into the open editor, so it owns no entry until OK.
    expect(useAssemblyStore.getState().undoStack).toHaveLength(0)

    fireEvent.click(cardAction('OK'))
    await tick()
    expect(useAssemblyStore.getState().undoStack).toHaveLength(1)
    expect(useAssemblyStore.getState().undoStack[0].label).toBe('Replace part')

    act(() => { executeCommand('undo') })
    await tick()
    expect(useAssemblyStore.getState().instances[0].doc_id).toBe('ghost')
  })

  // The picker sits behind the instance editor, and that editor's Cancel
  // promises to revert its own edits; a rebind must join the session rather
  // than land as its own step the Cancel cannot reach.
  it('Cancel reverts a rebind like the editor\'s other edits', async () => {
    h.loadContent = DANGLING_ASSEMBLY
    await renderLoaded()
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    await waitFor(() => expect(pickerItem('Bolt')).toBeTruthy())

    fireEvent.click(pickerItem('Bolt')!)
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }))
    await tick()
    expect(useAssemblyStore.getState().instances[0].doc_id).toBe('part-2')

    fireEvent.click(cardAction('Cancel'))
    await tick()
    expect(useAssemblyStore.getState().instances[0].doc_id).toBe('ghost')
    expect(useAssemblyStore.getState().undoStack).toHaveLength(0)
  })

  // A part deleted in another tab is still in the mount-time list. Opening the
  // editor re-reads the workspace, so the option is gone before it can be
  // picked (and the operation guard would refuse it by name if it were not).
  it('refreshes the rebind tiles when the instance editor opens', async () => {
    h.loadContent = DANGLING_ASSEMBLY
    await renderLoaded()
    h.list = h.list.filter(entry => entry.uuid !== 'part-2')

    fireEvent.click(screen.getByLabelText('Edit part instance'))
    await waitFor(() => {
      expect(pickerItem('Bracket')).toBeTruthy()
      expect(screen.queryByText('Bolt')).toBeNull()
    })
  })

  // A healthy part keeps its pose card; repicking is a deliberate field click,
  // not a modal that would bury Fixed, position and rotation on every edit.
  it('opens Replace part from the Part field and rebinds in one undo step', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    expect(screen.queryByRole('heading', { name: 'Replace part' })).toBeNull()

    fireEvent.click(screen.getByLabelText(/Part document/))
    await waitFor(() => {
      expect(pickerItem('Bracket')).toBeTruthy()
      const current = pickerItem('Bracket')!.closest('button')!
      expect(current).toHaveClass('selected')
    })
    expect(screen.getByRole('heading', { name: 'Replace part' })).toBeTruthy()
    const current = pickerItem('Bracket')!.closest('button')!
    expect(current).not.toBeDisabled()

    fireEvent.click(pickerItem('Bolt')!)
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }))
    await tick()
    expect(screen.queryByRole('heading', { name: 'Replace part' })).toBeNull()
    expect(useAssemblyStore.getState().instances[0].doc_id).toBe('part-2')
    // The insert is one step; the rebind folds into the open editor until OK.
    expect(useAssemblyStore.getState().undoStack).toHaveLength(1)

    fireEvent.click(cardAction('OK'))
    await tick()
    expect(useAssemblyStore.getState().undoStack).toHaveLength(2)
    expect(useAssemblyStore.getState().undoStack[1].label).toBe('Replace part')
    act(() => { executeCommand('undo') })
    await tick()
    expect(useAssemblyStore.getState().instances[0].doc_id).toBe('part-1')
  })

  it('leaves the document alone when the Replace dialog is cancelled', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    fireEvent.click(screen.getByLabelText(/Part document/))
    await waitFor(() => expect(pickerItem('Bolt')).toBeTruthy())

    fireEvent.click(pickerItem('Bolt')!)
    const dialog = document.querySelector('.dialog-component') as HTMLElement
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await tick()
    expect(screen.queryByRole('heading', { name: 'Replace part' })).toBeNull()
    expect(useAssemblyStore.getState().instances[0].doc_id).toBe('part-1')
    // Only the insert step remains: the cancelled pick wrote nothing.
    expect(useAssemblyStore.getState().undoStack).toHaveLength(1)
  })

  // The failed row's repair opens the picker without first opening the card:
  // a dangling part has no other useful edit.
  it('opens Replace part directly from the failed row menu', async () => {
    h.loadContent = DANGLING_ASSEMBLY
    await renderLoaded()
    act(() => {
      useAssemblyStore.setState({
        solveStatus: {
          verdict: 'none', residualNorm: 0, rank: 0, dof: 0, iters: 0,
          mates: {}, parts: { left: { failed: true, error: 'part doc not found: ghost' } },
        },
      })
    })

    const row = screen.getByText('Missing part').closest('.feature-item') as HTMLElement
    fireEvent.click(row.querySelector('[aria-label="Part options"]')!)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Replace part' }))
    await waitFor(() => expect(pickerItem('Bracket')).toBeTruthy())
    expect(screen.getByRole('heading', { name: 'Replace part' })).toBeTruthy()
    expect(useAssemblyStore.getState().editingSubject.kind).toBe('none')
  })

  it('rebinds from the failed row menu in one undo step without opening the card', async () => {
    h.loadContent = DANGLING_ASSEMBLY
    await renderLoaded()
    act(() => {
      useAssemblyStore.setState({
        solveStatus: {
          verdict: 'none', residualNorm: 0, rank: 0, dof: 0, iters: 0,
          mates: {}, parts: { left: { failed: true, error: 'part doc not found: ghost' } },
        },
      })
    })

    const row = screen.getByText('Missing part').closest('.feature-item') as HTMLElement
    fireEvent.click(row.querySelector('[aria-label="Part options"]')!)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Replace part' }))
    await waitFor(() => expect(pickerItem('Bolt')).toBeTruthy())
    fireEvent.click(pickerItem('Bolt')!)
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }))
    await tick()

    expect(useAssemblyStore.getState().editingSubject.kind).toBe('none')
    expect(useAssemblyStore.getState().instances[0].doc_id).toBe('part-2')
    expect(useAssemblyStore.getState().undoStack).toHaveLength(1)
    expect(useAssemblyStore.getState().undoStack[0].label).toBe('Replace part')
    act(() => { executeCommand('undo') })
    await tick()
    expect(useAssemblyStore.getState().instances[0].doc_id).toBe('ghost')
  })

  // The normal use: a healthy part swapped for a copy of itself.
  it('replaces a healthy part from its row menu in one undo step', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    const openMenu = () => {
      const row = document.querySelector('[aria-label="Part options"]')!
      fireEvent.click(row)
      fireEvent.click(screen.getByRole('menuitem', { name: 'Replace part' }))
    }

    openMenu()
    await waitFor(() => expect(pickerItem('Bracket')!.closest('button')).toHaveClass('selected'))
    // Confirming the document it already holds writes nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }))
    await tick()
    expect(screen.queryByRole('heading', { name: 'Replace part' })).toBeNull()
    expect(useAssemblyStore.getState().undoStack).toHaveLength(1)

    openMenu()
    await waitFor(() => expect(pickerItem('Bolt')).toBeTruthy())
    fireEvent.click(pickerItem('Bolt')!)
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }))
    await tick()
    expect(useAssemblyStore.getState().instances[0].doc_id).toBe('part-2')
    expect(useAssemblyStore.getState().editingSubject.kind).toBe('none')
    expect(useAssemblyStore.getState().undoStack).toHaveLength(2)
    expect(useAssemblyStore.getState().undoStack[1].label).toBe('Replace part')

    act(() => { executeCommand('undo') })
    await tick()
    expect(useAssemblyStore.getState().instances[0].doc_id).toBe('part-1')
  })

  it('commits an open card first, so the replacement is its own undo step', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    fireEvent.change(screen.getByLabelText('Position X, millimetres'), { target: { value: '7' } })
    await tick()

    // The edited row trades its tridot for OK and Cancel, so the menu comes from
    // the viewport's right release.
    const handle = useAssemblyStore.getState().instances[0].handle
    act(() => { useAssemblyStore.getState().openContextMenu([40, 60], { kind: 'part', handle }) })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Replace part' }))
    await waitFor(() => expect(pickerItem('Bolt')).toBeTruthy())
    expect(useAssemblyStore.getState().editingSubject.kind).toBe('none')
    fireEvent.click(pickerItem('Bolt')!)
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }))
    await tick()
    expect(useAssemblyStore.getState().instances[0].doc_id).toBe('part-2')
    expect(useAssemblyStore.getState().undoStack.map(entry => entry.label).slice(1))
      .toEqual(['Set position', 'Replace part'])

    // One undo takes the replacement alone and keeps the move.
    act(() => { executeCommand('undo') })
    await tick()
    expect(useAssemblyStore.getState().instances[0].doc_id).toBe('part-1')
    expect(useAssemblyStore.getState().instances[0].transform.tx).toBe(7)
  })

  // The editor opens its picker from the list the open refresh lands, not from
  // the snapshot it started with: a part deleted in another tab still gets its
  // one useful action instead of a healthy-looking chip.
  it('opens the picker when the bound part vanished since the last list read', async () => {
    h.loadContent = [
      'kind: assembly',
      'features:',
      '  - id: inst_present',
      '    kind: part_instance',
      '    instance:',
      '      handle: present',
      '      doc_id: part-1',
      '      doc_rev: 5',
      '      transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }',
      '',
    ].join('\n')
    await renderLoaded()
    h.list = h.list.filter(entry => entry.uuid !== 'part-1')

    fireEvent.click(screen.getByLabelText('Edit part instance'))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Replace part' })).toBeTruthy())
    expect(screen.getByLabelText(/Part document/)).toHaveTextContent('Missing part')
    expect(screen.queryByText('Bracket')).toBeNull()
  })

  // An explicit cancel retires the pending auto-open: the refresh it was
  // waiting on must not raise the same dialog again once it lands.
  it('does not reopen Replace part after a cancel when the pending refresh lands', async () => {
    h.loadContent = [
      'kind: assembly',
      'features:',
      '  - id: inst_present',
      '    kind: part_instance',
      '    instance:',
      '      handle: present',
      '      doc_id: part-1',
      '      doc_rev: 5',
      '      transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }',
      '',
    ].join('\n')
    const session = gatedSession([BRACKET, BOLT])
    await renderLoaded()
    session.hold()

    fireEvent.click(screen.getByLabelText('Edit part instance'))
    expect(screen.queryByRole('heading', { name: 'Replace part' })).toBeNull()
    fireEvent.click(screen.getByLabelText(/Part document/))
    expect(screen.getByRole('heading', { name: 'Replace part' })).toBeTruthy()
    const dialog = document.querySelector('.dialog-component') as HTMLElement
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await tick()

    await act(async () => { session.resolveHeld([BOLT]) })
    await waitFor(() => expect(screen.getByLabelText(/Part document/)).toHaveTextContent('Missing part'))
    expect(screen.queryByRole('heading', { name: 'Replace part' })).toBeNull()
  })

  // set_part_doc's cycle refusal is shown before any write, the same disabled
  // tile the insert path uses, so the two paths cannot disagree.
  it('disables a cycle-forming assembly in the rebind dialog with its reason', async () => {
    h.loadContent = DANGLING_ASSEMBLY
    h.list = [
      { uuid: 'part-1', name: 'Bracket', kind: 'part', meta: { rev: 5 } },
      { uuid: 'sub', name: 'Gripper', kind: 'assembly', meta: { rev: 1 } },
      { uuid: 'free', name: 'Stand', kind: 'assembly', meta: { rev: 1 } },
    ]
    installSessionFromList(h, { sub: ['asm-1'] })
    await renderLoaded()
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    await waitFor(() => expect(pickerItem('Gripper')).toBeTruthy())

    const gripper = pickerItem('Gripper')!.closest('button')!
    expect(gripper).toBeDisabled()
    expect(gripper.getAttribute('title')).toBe(
      'Adding Gripper would make a circular assembly: Gripper > this assembly',
    )
    // An assembly that does not cycle stays rebindable: an instance may change
    // kind, so no refusal is invented here and the write is not refused later.
    const stand = pickerItem('Stand')!.closest('button')!
    expect(stand).not.toBeDisabled()
    fireEvent.click(stand)
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }))
    await tick()
    expect(useAssemblyStore.getState().instances[0].doc_id).toBe('free')
    expect(screen.queryByText(/Part is not a live entry/)).toBeNull()
  })

  // A stored reference path can run through a document the workspace list no
  // longer names: the cycle reason still names the path without printing its id.
  it('names an unknown cycle member without its id', async () => {
    h.loadContent = DANGLING_ASSEMBLY
    h.list = [
      { uuid: 'part-1', name: 'Bracket', kind: 'part', meta: { rev: 5 } },
      { uuid: 'sub', name: 'Gripper', kind: 'assembly', meta: { rev: 1 } },
      { uuid: 'free', name: 'Stand', kind: 'assembly', meta: { rev: 1 } },
    ]
    installSessionFromList(h, { sub: ['gone'], gone: ['asm-1'] })
    await renderLoaded()
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    await waitFor(() => expect(pickerItem('Gripper')).toBeTruthy())

    const gripper = pickerItem('Gripper')!.closest('button')!
    expect(gripper).toBeDisabled()
    const title = gripper.getAttribute('title') ?? ''
    expect(title).toBe(
      'Adding Gripper would make a circular assembly: Gripper > an unnamed assembly > this assembly',
    )
    expect(title).not.toContain('gone')
  })

  it('lists the origin always shown and the three planes hidden by default, toggles one visible', async () => {
    await renderLoaded()
    // The origin is the always-drawn datum: its row is lit and has no eye.
    const originRow = screen.getByText('Origin').closest('.feature-item') as HTMLElement
    expect(originRow).toBeTruthy()
    expect(originRow.querySelector('.feature-visibility-btn')).toBeNull()
    expect(originRow.classList.contains('invisible')).toBe(false)
    for (const label of ['Top', 'Front', 'Right']) {
      expect(screen.getByLabelText(`Show ${label}`)).toBeTruthy()
    }

    fireEvent.click(screen.getByLabelText('Show Top'))
    await tick()

    // The eye flips to Hide and the doc records the plane as shown.
    expect(screen.getByLabelText('Hide Top')).toBeTruthy()
    const top = (useAssemblyStore.getState().doc?.features ?? []).find(f => f.id === 'AssemblyTop')
    expect(top?.visible).toBe(true)
    // Showing a plane never triggers a solve: it constrains nothing.
    expect(h.solveAssemblyViaWorker).toHaveBeenCalledTimes(1)
  })

  it('two instances of the same part get distinct handles', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    await insertPart('Bracket')
    const instances = useAssemblyStore.getState().instances
    expect(instances).toHaveLength(2)
    expect(instances[0].handle).not.toBe(instances[1].handle)
  })

  it('fixes the first inserted part and leaves the second free', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    expect(fixedFlags()).toEqual([true])
    await insertPart('Bolt')
    expect(fixedFlags()).toEqual([true, false])
  })

  it('fixes a sub-assembly inserted first', async () => {
    h.list = [{ uuid: 'sub', name: 'Stand', kind: 'assembly', meta: { rev: 1 } }]
    await renderLoaded()
    await insertPart('Stand')
    expect(fixedFlags()).toEqual([true])
  })

  it('never fixes a part again after the user unfixed the first one', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    fireEvent.click(screen.getByLabelText('Part options'))
    fireEvent.click(screen.getByText('Unfix'))
    await tick()
    expect(fixedFlags()).toEqual([false])
    await insertPart('Bolt')
    expect(fixedFlags()).toEqual([false, false])
  })

  it('hands the flag to no other part on delete, and fixes the next first insert', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    await insertPart('Bolt')
    const [first, second] = useAssemblyStore.getState().instances
    act(() => { executeCommand('delete_part', first.handle) })
    await tick()
    expect(fixedFlags()).toEqual([false])
    act(() => { executeCommand('delete_part', second.handle) })
    await tick()
    expect(fixedFlags()).toEqual([])
    await insertPart('Bracket')
    expect(fixedFlags()).toEqual([true])
  })

  it('undoes the first insert in one step and redoes it fixed', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    expect(useAssemblyStore.getState().undoStack).toHaveLength(1)
    act(() => { executeCommand('undo') })
    await tick()
    expect(fixedFlags()).toEqual([])
    act(() => { executeCommand('redo') })
    await tick()
    expect(fixedFlags()).toEqual([true])
  })

  it('fixes only the first part of a paste into an empty assembly', async () => {
    await renderLoaded()
    const clip = serializeAssemblyClip({
      oversolved: 1,
      kind: 'assembly-parts',
      workspace: 'asm-1',
      parts: ['part-1', 'part-2'].map(docId => ({
        key: docId, doc_id: docId, doc_rev: 1, transform: IDENTITY_TRANSFORM,
      })),
      mates: [],
    })
    const paste = async () => {
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', { value: { getData: () => clip } })
      act(() => { document.dispatchEvent(event) })
      await tick()
    }
    await paste()
    expect(fixedFlags()).toEqual([true, false])
    await paste()
    expect(fixedFlags()).toEqual([true, false, false, false])
  })

  it('fix toggle (in the options menu) marks the instance fixed', async () => {
    await renderLoaded()
    await insertFreePart('Bracket')
    fireEvent.click(screen.getByLabelText('Part options'))
    fireEvent.click(screen.getByText('Fix'))
    await tick()
    expect(useAssemblyStore.getState().instances[0].fixed).toBe(true)
  })

  // The menu verb pair is Fix/Unfix. The old wording (Ground/Unground) is gone,
  // and asserting its absence keeps a half-done rename from passing.
  it('offers Fix, then Unfix once the instance is fixed, and never the old wording', async () => {
    await renderLoaded()
    await insertFreePart('Bracket')
    fireEvent.click(screen.getByLabelText('Part options'))
    expect(screen.getByText('Fix')).toBeTruthy()
    expect(screen.queryByText('Ground (fix)')).toBeNull()
    fireEvent.click(screen.getByText('Fix'))
    await tick()

    fireEvent.click(screen.getByLabelText('Part options'))
    expect(screen.getByText('Unfix')).toBeTruthy()
    expect(screen.queryByText('Unground')).toBeNull()
  })

  // The solver's answer for parts welded into one group: one fixed part holds
  // them all, none fixed leaves the group six ways to move.
  const weldedSolve = (parts: readonly { handle: string; fixed?: boolean }[]) => {
    const free = parts.some(part => part.fixed) ? 0 : 6
    return {
      payload: {
        transforms: {}, bodies: {},
        status: {
          verdict: free === 0 ? 'fully_constrained' : 'underconstrained',
          residualNorm: 0, rank: 0, dof: free, iters: 1, mates: {}, parts: {},
          freeDof: Object.fromEntries(parts.map(part => [part.handle, free])),
        },
      },
    }
  }
  const freeDots = () => document.querySelectorAll('.row-badge--free').length
  const partMenu = async (row: number, item: 'Fix' | 'Unfix') => {
    fireEvent.click(screen.getAllByLabelText('Part options')[row])
    fireEvent.click(screen.getByText(item))
    await tick()
  }

  // Fixing one part also holds what is mated to it, so only a solve can tell
  // which dots go. The kernel's fix toggle test guards that it moves nothing.
  it('fixing a part clears the free dots and the readout, unfixing brings them back', async () => {
    h.solveAssemblyViaWorker.mockImplementation(async (_uuid, parts) => weldedSolve(parts))
    await renderLoaded()
    await insertFreePart('Bracket')
    await insertPart('Bolt')
    expect(freeDots()).toBe(2)
    expect(screen.getByTestId('assembly-dof-readout').textContent).toBe('6 degrees of freedom')

    await partMenu(0, 'Fix')
    expect(freeDots()).toBe(0)
    expect(screen.queryByTestId('assembly-dof-readout')).toBeNull()

    await partMenu(0, 'Unfix')
    expect(freeDots()).toBe(2)
    expect(screen.getByTestId('assembly-dof-readout').textContent).toBe('6 degrees of freedom')
  })

  // A solve drops the candidates an armed mate field is choosing from.
  it('a fix toggle under an armed mate field solves when the field closes', async () => {
    await renderLoaded()
    await insertFreePart('Bracket')
    const { handle } = useAssemblyStore.getState().instances[0]
    act(() => { useAssemblyStore.getState().setActiveMateField({ featureId: 'm1', field: 'ref_a' }) })
    const count = h.solveAssemblyViaWorker.mock.calls.length
    act(() => { executeCommand('set_part_fixed_oneshot', { handle, fixed: true }) })
    await tick()
    expect(h.solveAssemblyViaWorker).toHaveBeenCalledTimes(count)

    act(() => { useAssemblyStore.getState().setActiveMateField(null) })
    await tick()
    expect(h.solveAssemblyViaWorker).toHaveBeenCalledTimes(count + 1)
  })

  // A held part starts no drag, so the 0 the fixed part was measured at must not
  // outlive the flag.
  it('an unfixed part can be dragged once its solve has answered', async () => {
    h.solveAssemblyViaWorker.mockImplementation(async (_uuid, parts) => weldedSolve(parts))
    await renderLoaded()
    await insertPart('Bracket')
    const { handle } = useAssemblyStore.getState().instances[0]
    expect(useAssemblyStore.getState().solveStatus?.freeDof).toEqual({ [handle]: 0 })

    await partMenu(0, 'Unfix')

    expect(useAssemblyStore.getState().solveStatus?.freeDof).toEqual({ [handle]: 6 })
    act(() => { expect(useAssemblyStore.getState().beginPartDrag(handle, [0, 0, 0])).toBe(true) })
    act(() => useAssemblyStore.getState().cancelPartManipulation())
  })

  // The insert's solve was asked with the part fixed. Landing after the unfix,
  // it would lock the part again until some other edit solved.
  it('a part unfixed while its insert still solves can be dragged', async () => {
    await renderLoaded()
    let answerInsert = () => {}
    h.solveAssemblyViaWorker
      .mockImplementationOnce((_uuid, parts) => new Promise(resolve => {
        answerInsert = () => resolve(weldedSolve(parts))
      }))
      .mockImplementation(async (_uuid, parts) => weldedSolve(parts))
    await insertPart('Bracket')
    const { handle } = useAssemblyStore.getState().instances[0]
    expect(fixedFlags()).toEqual([true])
    await partMenu(0, 'Unfix')
    await act(async () => { answerInsert() })
    await tick()

    expect(useAssemblyStore.getState().solveStatus?.freeDof).toEqual({ [handle]: 6 })
    act(() => { expect(useAssemblyStore.getState().beginPartDrag(handle, [0, 0, 0])).toBe(true) })
    act(() => useAssemblyStore.getState().cancelPartManipulation())
  })

  it('delete removes the instance', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    fireEvent.click(screen.getByLabelText('Part options'))
    fireEvent.click(screen.getByText('Delete'))
    await tick()
    expect(useAssemblyStore.getState().instances).toHaveLength(0)
  })

  // The viewport's right release writes this store slice (covered by its own
  // suite); the page has to draw that menu and run the same command the tree's
  // menu runs, or a Fix from the viewport would be a silent no-op.
  it('draws the viewport right-click menu with the part items and fixes from it', async () => {
    await renderLoaded()
    await insertFreePart('Bracket')
    const handle = useAssemblyStore.getState().instances[0].handle
    act(() => { useAssemblyStore.getState().openContextMenu([40, 60], { kind: 'part', handle }) })

    const menu = document.querySelector('.tile-menu') as HTMLElement
    expect(menu).toBeTruthy()
    expect([...menu.querySelectorAll('.tile-menu-tile')].map(node => node.getAttribute('aria-label')))
      .toEqual(['Open in new tab', 'Hide', 'Show all parts', 'Replace part', 'Duplicate', 'Align', 'Fix', 'Delete'])

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Fix' }))
    await tick()
    expect(useAssemblyStore.getState().instances[0].fixed).toBe(true)
    expect(useAssemblyStore.getState().contextMenu).toBeNull()
  })

  it('opens the floating edit card for an edited instance and fixes via its switch', async () => {
    await renderLoaded()
    await insertFreePart('Bracket')
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    // The row carries no form any more: the card is the only place the fields
    // render, and the row marks itself as the subject the card describes.
    expect(document.querySelector('.feature-item.editing')).not.toBeNull()
    expect(document.querySelector('.feature-item.editing input')).toBeNull()
    expect(document.querySelector('.feature-edit-panel')).not.toBeNull()
    const fixed = screen.getByRole('switch', { name: 'Fixed' })
    expect(fixed).not.toBeChecked()
    fireEvent.click(fixed)
    await tick()
    expect(useAssemblyStore.getState().instances[0].fixed).toBe(true)
  })

  it('cancelling an instance edit reverts the fixed flag from the snapshot', async () => {
    await renderLoaded()
    await insertFreePart('Bracket')
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    fireEvent.click(screen.getByRole('switch', { name: 'Fixed' }))
    await tick()
    expect(useAssemblyStore.getState().instances[0].fixed).toBe(true)

    fireEvent.click(cardAction('Cancel'))
    await tick()
    await tick()  // let the revert's re-solve settle
    expect(useAssemblyStore.getState().instances[0].fixed).toBeFalsy()
  })

  it('cancelling an instance edit on a clean document does not mark it dirty', async () => {
    // The revert re-runs through `mutate`, which always sets dirty true; Cancel
    // must restore the flag to what it was when the editor opened, so a Cancel
    // on a saved doc cannot leave the save prompt lit.
    await renderLoaded()
    await insertFreePart('Bracket')
    fireEvent.click(screen.getByLabelText('Save'))
    await tick()
    await tick()
    expect(useUnsavedChangesStore.getState().dirty).toBe(false)

    fireEvent.click(screen.getByLabelText('Edit part instance'))
    fireEvent.click(screen.getByRole('switch', { name: 'Fixed' }))
    await tick()
    expect(useUnsavedChangesStore.getState().dirty).toBe(true)

    fireEvent.click(cardAction('Cancel'))
    await tick()
    await tick()  // let the revert's re-solve settle
    expect(useAssemblyStore.getState().instances[0].fixed).toBeFalsy()
    expect(useUnsavedChangesStore.getState().dirty).toBe(false)
  })

  it('editing an instance sets its position from the numeric fields', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    fireEvent.change(screen.getByLabelText('Position X, millimetres'), { target: { value: '7' } })
    await tick()
    expect(useAssemblyStore.getState().instances[0].transform.tx).toBe(7)
  })

  // The viewport draws the settled solved pose while the stored transform is the
  // placement seed. A position edit must carry the two untouched axes from the
  // drawn pose; building them from the seed writes the seed back over the bake.
  it('edits an instance from the drawn solved pose, not the seed', async () => {
    await renderLoaded()
    await insertFreePart('Bracket')
    const handle = useAssemblyStore.getState().instances[0].handle
    act(() => {
      useAssemblyStore.setState({
        transforms: { [handle]: { tx: 10, ty: 20, tz: 30, qx: 0, qy: 0, qz: 0, qw: 1 } },
      })
    })

    fireEvent.click(screen.getByLabelText('Edit part instance'))
    await tick()
    fireEvent.change(screen.getByLabelText('Position X, millimetres'), { target: { value: '5' } })
    await tick()
    expect(useAssemblyStore.getState().instances[0].transform).toMatchObject({ tx: 5, ty: 20, tz: 30 })
  })

  // The basis is frozen when the editor opens, so a background solve cannot
  // move the number fields under the typist. Switching the edited instance
  // recaptures it and resyncs.
  it('freezes the open instance editor basis and resyncs only when the edited instance changes', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    await insertPart('Bolt')
    const [a, b] = useAssemblyStore.getState().instances

    fireEvent.click(screen.getAllByLabelText('Edit part instance')[0])
    await tick()

    // A background solve moves A while its editor is open.
    act(() => {
      useAssemblyStore.setState({
        transforms: { [a.handle]: { tx: 10, ty: 20, tz: 30, qx: 0, qy: 0, qz: 0, qw: 1 } },
      })
    })
    await tick()
    // The fields keep the frozen basis (the seed), not the solved pose.
    expect((screen.getByLabelText('Position Y, millimetres') as HTMLInputElement).value).toBe('0')

    // Switching to B recaptures its drawn pose and resyncs the fields. While A
    // is editing its row shows OK/Cancel, so B's is the only pencil left.
    act(() => {
      useAssemblyStore.setState({
        transforms: {
          [a.handle]: { tx: 10, ty: 20, tz: 30, qx: 0, qy: 0, qz: 0, qw: 1 },
          [b.handle]: { tx: 0, ty: 6, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 },
        },
      })
    })
    fireEvent.click(screen.getAllByLabelText('Edit part instance')[0])
    await tick()
    expect((screen.getByLabelText('Position Y, millimetres') as HTMLInputElement).value).toBe('6')
  })

  // Opening a document paints the bare dark page while the load is pending: no
  // spinner and no status text, then the editor mounts with its own shell.
  it('shows only the blank page while the assembly loads', async () => {
    let resolveLoad!: (value: Awaited<ReturnType<typeof backendBundle.documents.load>>) => void
    vi.mocked(backendBundle.documents.load).mockReturnValueOnce(
      new Promise<Awaited<ReturnType<typeof backendBundle.documents.load>>>(resolve => { resolveLoad = resolve }),
    )
    const { container } = renderEditor()
    const viewer = container.querySelector('.document-viewer')
    expect(viewer).toBeTruthy()
    expect(viewer).toBeEmptyDOMElement()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByText('Loading...')).toBeNull()

    await act(async () => {
      resolveLoad({ kind: 'document', content: h.loadContent, name: 'My Assembly' })
    })
    await waitFor(() => expect(screen.getByLabelText('Insert part')).toBeTruthy())
  })

  // A failed load has no document. The editor previously rendered its toolbar,
  // tree and viewport over the null doc (every mutation a silent no-op); now
  // only the shell mounts, with the one failure dialog over it.
  it('shows the shell and one failure dialog, and no live editor, when the load fails', async () => {
    vi.mocked(backendBundle.documents.load).mockRejectedValueOnce(new Error('boom'))
    renderEditor()
    await tick()
    await tick()
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByText('The document could not be opened')).toBeTruthy()
    expect(screen.getByText('boom')).toBeTruthy()
    expect(screen.queryByLabelText('Insert part')).toBeNull()
  })

  // The stored document that failed to open: no `oversolved`, `version` or
  // `kind`, so the gate stamps the kind and the editor mounts instead of the
  // modal-plus-panel dead end.
  it('opens a stored assembly that lost its kind stamp', async () => {
    h.loadContent = 'features:\n  - id: AssemblyOrigin\n    kind: origin\n'
    await renderLoaded()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText('Insert part')).toBeTruthy()
    expect(useAssemblyStore.getState().doc?.kind).toBe('assembly')
  })

  // One refusal, one surface: the page used to stack a modal over the terminal
  // panel and show the same failure twice. The shell now stays and the one
  // document-scope failure dialog carries the field and the raw text itself.
  it('shows an unreadable assembly as one failure surface with its raw text', async () => {
    h.loadContent = 'features:\n  - id: f1\n    kind: not_a_kind\n'
    await renderLoaded()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(document.querySelectorAll('.failure-dialog')).toHaveLength(1)
    expect(screen.getByText('Could not open "My Assembly"')).toBeTruthy()
    expect(screen.getAllByText(/features\[0\]\.kind/).length).toBeGreaterThan(0)
    const text = screen.getByLabelText('Raw document text') as HTMLTextAreaElement
    expect(text.value).toBe(h.loadContent)
    expect(text.readOnly).toBe(true)
    expect(screen.getByRole('button', { name: 'Export raw' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Back to documents' })).toBeTruthy()
  })

  it('proceeds past an unreadable feature and opens the assembly without it', async () => {
    h.loadContent = 'features:\n  - id: AssemblyOrigin\n    kind: origin\n  - id: x1\n    kind: not_a_kind\n'
    await renderLoaded()
    expect(screen.getByText('Could not open "My Assembly"')).toBeTruthy()
    expect(screen.getByText('Proceeding skips 1 unreadable feature: not a kind 1.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Proceed' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(useAssemblyStore.getState().doc?.features?.map(feature => feature.id)).toEqual(['AssemblyOrigin'])
    expect(screen.getByLabelText('Insert part')).toBeTruthy()
  })

  it('the failed-load shell navigates back to the workspace, not the documents grid', async () => {
    vi.mocked(backendBundle.documents.load).mockRejectedValueOnce(new Error('boom'))
    renderEditor()
    await tick()
    await tick()
    fireEvent.click(screen.getByRole('button', { name: 'Back to documents' }))
    expect(navigateSpy).toHaveBeenCalledWith('/workspaces')
    expect(navigateSpy).not.toHaveBeenCalledWith('/documents')
  })

  // The editing subject is one tagged value, so an instance editor replaces an
  // open mate editor rather than stacking a second one. The store makes this
  // structural; the page test pins that the tree renders exactly one.
  it('opening an instance editor closes an open mate editor', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    act(() => { executeCommand('insert_mate_fixed') })
    await tick()
    expect(screen.getAllByText('Pick a reference').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByLabelText('Edit part instance'))
    await tick()
    expect(screen.queryAllByText('Pick a reference')).toHaveLength(0)
    expect(useAssemblyStore.getState().editingSubject.kind).toBe('instance')
  })

  // The assembly editor's navigator is the part editor's floating layout: one
  // overlay column over the stage, no opaque sidebar beside it.
  it('renders the navigator as a floating column inside the viewport stage', async () => {
    await renderLoaded()
    expect(document.querySelector('.doc-sidebar')).toBeNull()
    const stage = document.querySelector('.viewport-stage')
    expect(stage).not.toBeNull()
    const left = stage!.querySelector('.floating-left')
    expect(left).not.toBeNull()
    expect(left!.querySelector('.document-panel')).not.toBeNull()
    expect(left!.querySelector('.sidebar-top.glass-panel')).not.toBeNull()
    expect(left!.querySelector('.sidebar-bottom.glass-panel')).not.toBeNull()
  })

  it('opens the right card on a row Edit and leaves the row without a form', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    fireEvent.click(screen.getByLabelText('Edit part instance'))

    const card = document.querySelector('.feature-edit-panel') as HTMLElement
    expect(card).not.toBeNull()
    expect(document.querySelector('.floating-right')!.contains(card)).toBe(true)
    // The card lives in the same flow stack the part editor uses, where its
    // status card can follow it.
    expect(document.querySelector('.right-overlay-stack')!.contains(card)).toBe(true)
    expect(card.querySelector('.card-header-title')!.textContent).toBe('Bracket')
    // The form is in the card, never in the row it describes.
    expect(card.querySelector('input')).not.toBeNull()
    expect(document.querySelector('.feature-item.editing input')).toBeNull()
  })

  it('opens the section card alone in the right column when nothing is being edited', async () => {
    await renderLoaded()
    act(() => { useSectionStore.setState({ enabled: true }) })

    const right = document.querySelector('.floating-right')
    expect(right).not.toBeNull()
    const stack = right!.querySelector('.right-overlay-stack')
    expect(stack).not.toBeNull()
    const cards = stack!.querySelectorAll('.feature-edit-panel')
    expect(cards).toHaveLength(1)
    expect(cards[0].classList.contains('section-panel')).toBe(true)
    // Picking a face or plane is a part-editor action.
    expect(screen.queryByRole('button', { name: 'Pick' })).toBeNull()
  })

  it('stacks the section card beside an open mate card', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    act(() => { executeCommand('insert_mate_fixed') })
    await tick()
    // A freshly added mate opens its editor card.
    act(() => { useSectionStore.setState({ enabled: true }) })

    const stack = document.querySelector('.right-overlay-stack')!
    const cards = stack.querySelectorAll('.feature-edit-panel')
    expect(cards).toHaveLength(2)
    expect(stack.querySelector('.section-panel')).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Pick' })).toBeNull()
    expect(useAssemblyStore.getState().editingSubject.kind).toBe('mate')
  })

  it('closes the right column on the section tick, and changes no document', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    expect(document.querySelector('.floating-right')).toBeNull()
    const undoBefore = useAssemblyStore.getState().undoStack
    const docBefore = useAssemblyStore.getState().doc
    const unsavedBefore = useUnsavedChangesStore.getState().dirty
    act(() => { useSectionStore.getState().setEnabled(true) })
    expect(document.querySelector('.floating-right')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: SECTION_TICK }))
    expect(document.querySelector('.floating-right')).toBeNull()
    expect(useSectionStore.getState().enabled).toBe(true)

    act(() => { useSectionStore.getState().openControls() })
    expect(document.querySelector('.floating-right .section-panel')).not.toBeNull()
    expect(useAssemblyStore.getState().undoStack).toBe(undoBefore)
    expect(useAssemblyStore.getState().doc).toBe(docBefore)
    expect(useUnsavedChangesStore.getState().dirty).toBe(unsavedBefore)
  })

  it('keeps the right column for an open mate card after the section tick', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    act(() => { executeCommand('insert_mate_fixed') })
    await tick()
    act(() => { useSectionStore.getState().setEnabled(true) })

    fireEvent.click(screen.getByRole('button', { name: SECTION_TICK }))
    expect(document.querySelector('.section-panel')).toBeNull()
    expect(document.querySelectorAll('.right-overlay-stack .feature-edit-panel')).toHaveLength(1)
    expect(useAssemblyStore.getState().editingSubject.kind).toBe('mate')
  })

  it('commits from the row OK and closes the card', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    fireEvent.change(screen.getByLabelText('Position X, millimetres'), { target: { value: '7' } })
    await tick()

    fireEvent.click(rowAction('OK'))
    await tick()
    expect(document.querySelector('.feature-edit-panel')).toBeNull()
    expect(document.querySelector('.feature-item.editing')).toBeNull()
    expect(useAssemblyStore.getState().undoStack.map(e => e.label)).toContain('Set position')
  })

  it('commits from the card OK and clears the row editing state', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    fireEvent.change(screen.getByLabelText('Position X, millimetres'), { target: { value: '7' } })
    await tick()

    fireEvent.click(cardAction('OK'))
    await tick()
    expect(document.querySelector('.feature-edit-panel')).toBeNull()
    expect(document.querySelector('.feature-item.editing')).toBeNull()
    expect(useAssemblyStore.getState().instances[0].transform.tx).toBe(7)
  })

  // The mate row's own pair is the other end of its edit, exactly as the
  // instance row's is: OK commits the coalesced session and closes the card.
  it('commits a mate edit from the mate row OK', async () => {
    await renderLoaded()
    act(() => { executeCommand('insert_mate_fixed') })
    await tick()
    fireEvent.change(screen.getByLabelText('Offset X, millimetres'), { target: { value: '5' } })
    await tick()
    const id = useAssemblyStore.getState().mates[0].id
    expect(findMate(useAssemblyStore.getState().doc!, id)!.offset).toEqual({ x: 5 })
    expect(useAssemblyStore.getState().undoStack).toHaveLength(1)  // the Add mate step

    fireEvent.click(rowAction('OK'))
    await tick()
    expect(document.querySelector('.feature-edit-panel')).toBeNull()
    expect(document.querySelector('.feature-item.editing')).toBeNull()
    expect(useAssemblyStore.getState().undoStack.map(e => e.label)).toEqual(['Add mate', 'Edit mate'])
  })

  it('cancels a mate edit from the mate row Cancel', async () => {
    await renderLoaded()
    act(() => { executeCommand('insert_mate_fixed') })
    await tick()
    fireEvent.change(screen.getByLabelText('Offset X, millimetres'), { target: { value: '5' } })
    await tick()
    const id = useAssemblyStore.getState().mates[0].id
    expect(findMate(useAssemblyStore.getState().doc!, id)!.offset).toEqual({ x: 5 })

    fireEvent.click(rowAction('Cancel'))
    await tick()
    await tick()  // let the revert's re-solve settle
    expect(document.querySelector('.feature-edit-panel')).toBeNull()
    expect(document.querySelector('.feature-item.editing')).toBeNull()
    expect(findMate(useAssemblyStore.getState().doc!, id)!.offset).toBeUndefined()
    expect(useAssemblyStore.getState().undoStack).toHaveLength(1)  // only Add mate
  })

  // One tagged subject means a mate insert replaces the instance editor rather
  // than stacking a second card.
  it('switches the card to the mate when a mate opens over an instance edit', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    expect(screen.getByLabelText('Position X, millimetres')).toBeTruthy()

    act(() => { executeCommand('insert_mate_fixed') })
    await tick()

    const card = document.querySelector('.feature-edit-panel') as HTMLElement
    expect(card.querySelector('.card-header-title')!.textContent).toBe('Fixed 1')
    expect(card.querySelector('.mate-editor')).not.toBeNull()
    expect(screen.queryByLabelText('Position X, millimetres')).toBeNull()
    expect(document.querySelectorAll('.feature-edit-panel')).toHaveLength(1)
    expect(useAssemblyStore.getState().editingSubject.kind).toBe('mate')
  })

  // Export moved to the header's document group; the editor toolbar keeps only
  // the authoring tools (insert part and the mate kinds).
  it('keeps Export assembly out of the editor toolbar', async () => {
    await renderLoaded()
    const exportButton = screen.getByLabelText('Export assembly')
    expect(document.querySelector('.editor-toolbar')?.contains(exportButton)).toBe(false)
    expect(exportButton.closest('.app-header')).not.toBeNull()
  })

  async function importStepFile(
    file: { name: string; size: number; arrayBuffer: () => Promise<ArrayBuffer> },
    mode: 'Add as one part' | 'Add a part per solid' = 'Add as one part',
  ) {
    const created: HTMLInputElement[] = []
    const make = document.createElement.bind(document)
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string, opts?: ElementCreationOptions) => {
      const element = make(tag as never, opts)
      if (tag === 'input') created.push(element as HTMLInputElement)
      return element
    }) as typeof document.createElement)
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})

    fireEvent.click(screen.getByLabelText('Import STEP'))

    const input = created[0]
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(async () => { await input.onchange?.(new Event('change')) })

    createSpy.mockRestore()
    clickSpy.mockRestore()

    // A STEP asks how to land before anything is written; these tests pick the
    // mode row and confirm, the way the header gesture does.
    const choice = screen.queryByLabelText(mode)
    if (choice !== null) {
      fireEvent.click(choice)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import' })) })
    }
  }

  it('imports a STEP into the workspace and instances the new part', async () => {
    h.addStepPart.mockResolvedValue({ partId: 'step-part', fileId: 'step-file', name: 'Bracket', reused: false })
    await renderLoaded()

    const bytes = new Uint8Array([1, 2, 3])
    await importStepFile({ name: 'bracket.step', size: 3, arrayBuffer: async () => bytes.buffer })
    await tick()

    // The open workspace, not the document id, is where the pair lands.
    expect(h.addStepPart).toHaveBeenCalledWith('asm-1', expect.any(Uint8Array), { fileName: 'bracket.step' })
    const instances = useAssemblyStore.getState().instances
    expect(instances).toHaveLength(1)
    expect(instances[0]).toMatchObject({ doc_id: 'step-part', fixed: true })
  })

  it('imports a STEP as one part per solid into this assembly', async () => {
    h.splitStepViaWorker.mockResolvedValue({
      solids: [{ bytes: new Uint8Array([1]), volume: 1 }, { bytes: new Uint8Array([2]), volume: 2 }],
      leftovers: 0,
    })
    h.addStepAssembly.mockResolvedValue({
      assemblyId: 'asm-1',
      parts: [
        { id: 'step-part-1', name: 'Bracket_1', fileId: 'step-file-1' },
        { id: 'step-part-2', name: 'Bracket_2', fileId: 'step-file-2' },
      ],
      fileIds: ['step-file-1', 'step-file-2'],
    })
    await renderLoaded()

    const bytes = new Uint8Array([1, 2, 3])
    await importStepFile({ name: 'bracket.step', size: 3, arrayBuffer: async () => bytes.buffer }, 'Add a part per solid')
    await tick()

    expect(h.splitStepViaWorker).toHaveBeenCalledWith(expect.any(Uint8Array))
    // The aggregate is the open assembly's: no second assembly document, and the
    // parts land in the workspace before the batch instance command runs.
    expect(h.addStepAssembly).toHaveBeenCalledWith('asm-1', expect.any(Uint8Array), {
      fileName: 'bracket.step',
      mode: 'assembly_split',
      solids: [new Uint8Array([1]), new Uint8Array([2])],
      intoAssembly: 'asm-1',
    })
    expect(useAssemblyStore.getState().instances.map(instance => instance.doc_id))
      .toEqual(['step-part-1', 'step-part-2'])
    // The assembly was empty, so the first of the batch arrives fixed.
    expect(fixedFlags()).toEqual([true, false])
  })

  it('offers a STEP part imported while the assembly is open to the rebind picker', async () => {    h.loadContent = DANGLING_ASSEMBLY
    // The workspace write the import performs is what a later list sees.
    h.addStepPart.mockImplementation(async () => {
      h.list = [...h.list, { uuid: 'step-part', name: 'Housing', kind: 'part', meta: { rev: 0 } }]
      return { partId: 'step-part', fileId: 'step-file', name: 'Housing', reused: false }
    })
    await renderLoaded()

    const bytes = new Uint8Array([1, 2, 3])
    await importStepFile({ name: 'housing.step', size: 3, arrayBuffer: async () => bytes.buffer })
    await tick()
    await tick()  // the refresh the import asks for

    // The dangling row is first; the imported instance follows it. Its editor
    // opens straight into the picker, which lists the new part as a repair.
    fireEvent.click(screen.getAllByLabelText('Edit part instance')[0])
    await waitFor(() => expect(pickerItem('Housing')).toBeTruthy())
    expect(screen.getByRole('heading', { name: 'Replace part' })).toBeTruthy()
  })

  it('rejects an oversize STEP before reading it', async () => {
    await renderLoaded()
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(8))

    await importStepFile({ name: 'huge.step', size: MAX_STEP_IMPORT_BYTES + 1, arrayBuffer })

    expect(arrayBuffer).not.toHaveBeenCalled()
    expect(h.addStepPart).not.toHaveBeenCalled()
    expect(screen.getByText(/too large/)).toBeTruthy()
  })

  // Every toolbar button routes through the command registry, so a test can
  // replace the registered handler and prove the click reaches it.
  it('routes the toolbar through the command registry', async () => {
    await renderLoaded()
    const insertPart = vi.fn()
    const insertMate = vi.fn()
    const exportAssembly = vi.fn()
    // Override the page's registry slot with a shim table, the way a script or
    // a test can replace handlers; the toolbar button must reach it.
    const overrides = new CommandRegistry<AssemblyCommandContext>(() => assemblyContext())
    overrides.register(CommandRegistry.legacySpec('insert_part_instance', insertPart))
    overrides.register(CommandRegistry.legacySpec('insert_mate_fixed', insertMate))
    overrides.register(CommandRegistry.legacySpec('export_assembly', exportAssembly))
    act(() => { setEditorCommandRegistry('assembly', overrides) })

    fireEvent.click(screen.getByLabelText('Insert part'))
    expect(insertPart).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByLabelText('Insert Fixed mate'))
    expect(insertMate).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByLabelText('Export assembly'))
    expect(exportAssembly).toHaveBeenCalledOnce()
  })

  // Escape is shared with modals. While a dialog claims it, the assembly
  // cancel_edit must stand down so dismissing the dialog does not also rewind an
  // open edit session (the assembly analogue of cancel_draw's stand-down).
  it('Escape while a modal is open does not cancel the open edit', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    fireEvent.click(screen.getByLabelText('Edit part instance'))
    fireEvent.change(screen.getByLabelText('Position X, millimetres'), { target: { value: '7' } })
    await tick()
    expect(useAssemblyStore.getState().instances[0].transform.tx).toBe(7)

    // Open the part picker: its Dialog claims Escape while it is up.
    act(() => { executeCommand('insert_part_instance') })
    await tick()

    // dispatchKey only maps Escape to cancel_edit while DocumentPage says the
    // assembly editor is active; set that here since this test mounts the page.
    useEditorModeStore.getState().setActiveEditor('assembly')
    fireEvent.keyDown(window, { key: 'Escape' })
    await tick()

    // The edit is still open and was not rewound to its pre-session position.
    expect(useAssemblyStore.getState().editingSubject.kind).toBe('instance')
    expect(useAssemblyStore.getState().instances[0].transform.tx).toBe(7)
    useEditorModeStore.getState().setActiveEditor(null)
  })

  it('clicking a part row selects it without opening the part document', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    const handle = useAssemblyStore.getState().instances[0].handle
    await waitFor(() => screen.getByText('Bracket'))
    fireEvent.click(screen.getByText('Bracket'))
    await tick()
    // A click selects, it does not navigate into the part.
    expect(useAssemblyStore.getState().subject).toEqual({ kind: 'part', handle, from: 'tree' })
    expect(navigateSpy).not.toHaveBeenCalledWith('/documents/part-1')
  })

  it('the options menu opens the part in a new tab, never in place', async () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null)
    await renderLoaded()
    await insertPart('Bracket')
    await waitFor(() => screen.getByText('Bracket'))
    fireEvent.click(screen.getByLabelText('Part options'))
    // Opening in place was dropped: a part now only ever opens in a new tab, so
    // the assembly it was reached from stays on screen behind it.
    expect(screen.queryByText('Open')).toBeNull()
    fireEvent.click(screen.getByText('Open in new tab'))
    await tick()
    expect(openSpy).toHaveBeenCalledWith('/base/workspaces/asm-1/entries/part-1', '_blank')
    expect(navigateSpy).not.toHaveBeenCalledWith('/documents/part-1')
    // Assembly state is unchanged by opening the part.
    expect(useAssemblyStore.getState().instances).toHaveLength(1)
    openSpy.mockRestore()
  })

  it('the options menu duplicates a part in place', async () => {
    await renderLoaded()
    await insertPart('Bracket')
    const original = useAssemblyStore.getState().instances[0]
    await waitFor(() => screen.getByText('Bracket'))
    fireEvent.click(screen.getByLabelText('Part options'))
    fireEvent.click(screen.getByText('Duplicate'))
    await tick()

    const insts = useAssemblyStore.getState().instances
    expect(insts).toHaveLength(2)
    expect(insts[1].doc_id).toBe(original.doc_id)
    expect(insts[1].handle).not.toBe(original.handle)
    // The copy gets an authored-order ordinal so the tree can tell the two
    // placements of one document apart, which is also what the mate chips use.
    expect(screen.getByText('Bracket')).toBeTruthy()
    expect(screen.getByText('Bracket (2)')).toBeTruthy()
  })

  it('raises a persistent error toast for failed and unavailable verdicts and withdraws it when the verdict clears', async () => {
    await renderLoaded()
    await waitFor(() => expect(h.solveAssemblyViaWorker).toHaveBeenCalled())
    vi.useFakeTimers()
    try {
      for (const [verdict, error] of [
        ['failed', 'bad magic'],
        ['unavailable', 'Mate solver not available.'],
      ] as const) {
        act(() => {
          useAssemblyStore.setState({
            solveStatus: {
              verdict, error, residualNorm: 0, rank: 0, dof: 0, iters: 0, mates: {}, parts: {},
            },
          })
        })
        const alert = screen.getByRole('alert')
        expect(alert).toHaveTextContent(`Solver error: ${error}`)
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
        expect(screen.getByRole('alert')).toHaveTextContent(`Solver error: ${error}`)
        act(() => { useAssemblyStore.setState({ solveStatus: null }) })
        expect(screen.queryByRole('alert')).toBeNull()
      }
    } finally {
      vi.useRealTimers()
    }
  }, 10000)

  it('dismisses the sticky solver-error toast when the editor unmounts', async () => {
    const view = renderEditor()
    await tick()
    await tick()
    await waitFor(() => expect(h.solveAssemblyViaWorker).toHaveBeenCalled())
    act(() => {
      useAssemblyStore.setState({
        solveStatus: {
          verdict: 'unavailable', error: 'Mate solver not available.',
          residualNorm: 0, rank: 0, dof: 0, iters: 0, mates: {}, parts: {},
        },
      })
    })
    expect(screen.getByRole('alert')).toHaveTextContent('Solver error: Mate solver not available.')
    view.rerender(<ToastProvider><div /></ToastProvider>)
    expect(screen.queryByRole('alert')).toBeNull()
  }, 10000)

  it('keeps an overconstrained verdict as an ordinary timed error toast', async () => {
    await renderLoaded()
    await waitFor(() => expect(h.solveAssemblyViaWorker).toHaveBeenCalled())
    vi.useFakeTimers()
    try {
      act(() => {
        useAssemblyStore.setState({
          solveStatus: {
            verdict: 'overconstrained', residualNorm: 0.5, rank: 0, dof: 0, iters: 0, mates: {}, parts: {},
          },
        })
      })
      const message = 'Solver error: The mates cannot all be satisfied.'
      expect(screen.getByRole('alert')).toHaveTextContent(message)
      await act(async () => { await vi.advanceTimersByTimeAsync(7001) })
      expect(screen.queryByText(message)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  }, 10000)
})
