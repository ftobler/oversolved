// The page joins the assembly clipboard to its viewport: a copy asks the
// viewport for the middle of the parts, and a paste asks it for the shift from
// that point to the cursor. The two answers themselves are the viewport's own
// tests; here they are stand-ins, and the pasted pose depends on both.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { forwardRef, useImperativeHandle, type ReactNode } from 'react'
import { act, waitFor } from '@testing-library/react'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import type { Vec3 } from '@/utils/transform3d'

const h = vi.hoisted(() => ({
  loadContent: '',
  list: [{ uuid: 'part-1', name: 'Bracket', kind: 'part', meta: { rev: 1 } }],
  partsCentre: vi.fn(),
  shiftToCursor: vi.fn(),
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
vi.mock('@/components/Viewport/AssemblyViewport', () => ({
  default: forwardRef((_props, ref) => {
    useImperativeHandle(ref, () => ({
      captureScreenshotForSaving: vi.fn(async () => null),
      partsCentre: h.partsCentre,
      shiftToCursor: h.shiftToCursor,
    }))
    return <div data-testid="assembly-viewport" />
  }),
}))
vi.mock('@/kernel/worker/anchorSolverClient', () => ({
  solveAssemblyViaWorker: vi.fn(async () => ({ payload: { transforms: {}, bodies: {} } })),
  setRelayHandlers: vi.fn(),
  clearRelayHandlers: vi.fn(),
}))
vi.mock('@/kernel/worker/solverClient', () => ({
  buildBundleViaWorker: vi.fn(),
  exportAssemblyViaWorker: vi.fn(),
}))

import { tick, renderEditor, installSessionFromList } from './AssemblyEditor.harness'

const ONE_PART = [
  'kind: assembly',
  'features:',
  '  - id: inst_left',
  '    kind: part_instance',
  '    instance:',
  '      handle: left',
  '      doc_id: part-1',
  '      doc_rev: 1',
  '      transform: { tx: 10, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }',
  '',
].join('\n')

const store = () => useAssemblyStore.getState()

function clipboardEvent(type: 'copy' | 'paste', data: { text: string }): void {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { setData: (_type: string, value: string) => { data.text = value }, getData: () => data.text },
  })
  document.dispatchEvent(event)
}

beforeEach(() => {
  h.loadContent = ONE_PART
  h.partsCentre.mockReset().mockReturnValue([30, 0, 0])
  // The cursor stands at x = 500, so the shift says which centre it was given.
  h.shiftToCursor.mockReset().mockImplementation(([x]: Vec3): Vec3 => [500 - x, 0, 0])
  store().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  store().resetTransientAssemblyState()
  store().selectPart(null)
  installSessionFromList(h)
})

describe('AssemblyEditor paste at the cursor', () => {
  it('shifts the paste by the viewport answer for the centre the copy measured', async () => {
    renderEditor()
    await waitFor(() => expect(store().instances).toHaveLength(1))
    await tick()
    act(() => { store().selectPart('left') })

    const data = { text: '' }
    act(() => { clipboardEvent('copy', data) })
    expect(h.partsCentre).toHaveBeenCalledWith(['left'])
    act(() => { clipboardEvent('paste', data) })
    await tick()

    // The source stays at 10; the copy moves by 500 - 30.
    expect(store().instances.map(inst => inst.transform.tx)).toEqual([10, 480])
  })
})
