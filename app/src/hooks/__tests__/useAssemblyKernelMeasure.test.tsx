// @vitest-environment jsdom
//
// The assembly kernel readout resolves picks through leaf documents before
// asking the Worker. These tests pin the leaf spec/pose sent for a composite
// element pick, the group form for a composite whole-instance pick, and the
// named row failure when a leaf document cannot be read.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssemblyDoc, PartResult, Transform3D } from '@/types/cad'

const { measureMock, loadMock } = vi.hoisted(() => ({
  measureMock: vi.fn(),
  loadMock: vi.fn(),
}))

vi.mock('@/kernel/worker/solverClient', () => ({
  measureAssemblyViaWorker: measureMock,
}))
vi.mock('@/adapters/backend', () => ({
  backendBundle: { documents: { load: loadMock } },
}))

import { useAssemblyKernelMeasure } from '@/hooks/useAssemblyKernelMeasure'
import { KERNEL_ASK_DEBOUNCE_MS } from '@/hooks/useKernelAsk'
import { useAssemblyStore } from '@/stores/assemblyStore'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'

function at(tx: number, ty = 0, tz = 0): Transform3D {
  return { ...IDENTITY_TRANSFORM, tx, ty, tz }
}

function compositePart(leafPath: string, leafIndex: number): PartResult {
  return {
    id: `sub:body_${leafIndex}`,
    created_by: 'sub',
    modified_by: [],
    leaf_path: leafPath,
    leaf_body: leafIndex,
  }
}

const DOC: AssemblyDoc = { kind: 'assembly', features: [] }

async function afterDebounce(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, KERNEL_ASK_DEBOUNCE_MS + 30))
  })
}

describe('useAssemblyKernelMeasure', () => {
  beforeEach(() => {
    measureMock.mockReset()
    loadMock.mockReset()
    loadMock.mockImplementation(async (docId: string) => ({
      content: 'kind: part\nfeatures: []',
      name: docId,
    }))
    useAssemblyStore.setState({
      leaves: {},
      parts: {},
      transforms: {},
      pickGeometryPose: {},
      manipulation: null,
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('sends a composite face ask to the leaf part spec, pose and leaf body', async () => {
    measureMock.mockResolvedValue({ value: 6000 })
    useAssemblyStore.setState({
      leaves: {
        sub: [{ doc_id: 'doc-left', transform: at(100, 0, 10), visible: true, path: 'left' }],
      },
      parts: { 'sub:body_0': compositePart('left', 1) },
    })
    const ask = { op: 'area' as const, picks: [{ handle: 'sub', partIndex: 0, kind: 'face' as const, index: 2 }] }
    const { result } = renderHook(() =>
      useAssemblyKernelMeasure(ask, DOC, { sub: at(500) }),
    )
    await afterDebounce()

    expect(result.current.lines).toEqual(['area 6000.000 mm²'])
    expect(measureMock).toHaveBeenCalledWith(
      [{
        handle: 'sub/left',
        spec: expect.objectContaining({ id: 'doc-left', kind: 'part' }),
        transform: at(100, 0, 10),
      }],
      'area',
      [{ handle: 'sub/left', partIndex: 1, kind: 'face', index: 2 }],
      undefined,
    )
  })

  it('sends and keys by the direct leaf part_id, re-asking after a same-document part rebind', async () => {
    measureMock.mockResolvedValue({ value: 42 })
    useAssemblyStore.setState({
      leaves: {
        direct: [{ doc_id: 'doc-part', part_id: 'body_a', transform: at(5), visible: true }],
      },
      parts: {},
    })
    const ask = { op: 'volume' as const, picks: [{ handle: 'direct', kind: 'body' as const }] }
    renderHook(() =>
      useAssemblyKernelMeasure(ask, DOC, { direct: at(5) }),
    )
    await afterDebounce()
    expect(measureMock).toHaveBeenCalledTimes(1)
    expect(measureMock.mock.calls[0][0][0]).toMatchObject({ handle: 'direct', partId: 'body_a' })
    expect(JSON.stringify(measureMock.mock.calls[0][0][0].spec)).toContain('doc-part')

    act(() => {
      useAssemblyStore.setState({
        leaves: {
          direct: [{ doc_id: 'doc-part', part_id: 'body_b', transform: at(5), visible: true }],
        },
      })
    })
    await afterDebounce()
    expect(measureMock).toHaveBeenCalledTimes(2)
    expect(measureMock.mock.calls[1][0][0]).toMatchObject({ handle: 'direct', partId: 'body_b' })
  })

  it('sends a composite body volume as one group over its visible leaves', async () => {
    measureMock.mockResolvedValue({ value: 123, extra: [{ kind: 'area', value: 60, label: 'area' }] })
    useAssemblyStore.setState({
      leaves: {
        sub: [
          { doc_id: 'doc-left', transform: at(100), visible: true, path: 'left' },
          { doc_id: 'doc-right', transform: at(200), visible: true, path: 'right' },
        ],
      },
      parts: {},
    })
    const ask = { op: 'volume' as const, picks: [{ handle: 'sub', kind: 'body' as const }] }
    const { result } = renderHook(() =>
      useAssemblyKernelMeasure(ask, DOC, { sub: at(500) }),
    )
    await afterDebounce()

    expect(result.current.lines).toEqual(['volume 123.000 mm³', 'area 60.000 mm²'])
    const [parts, op, picks] = measureMock.mock.calls[0]
    expect(op).toBe('volume')
    expect(parts.map((part: { handle: string }) => part.handle)).toEqual(['sub/left', 'sub/right'])
    expect(parts.map((part: { transform: Transform3D }) => part.transform)).toEqual([at(100), at(200)])
    expect(picks).toEqual([{ kind: 'group', handles: ['sub/left', 'sub/right'] }])
  })

  it('composes the top-level settling delta onto a composite leaf pose', async () => {
    measureMock.mockResolvedValue({ value: 6000 })
    useAssemblyStore.setState({
      leaves: {
        sub: [{ doc_id: 'doc-left', transform: at(100, 0, 10), visible: true, path: 'left' }],
      },
      parts: { 'sub:body_0': compositePart('left', 1) },
      pickGeometryPose: { sub: at(500) },
    })
    const ask = { op: 'area' as const, picks: [{ handle: 'sub', partIndex: 0, kind: 'face' as const, index: 2 }] }
    const { result } = renderHook(() =>
      useAssemblyKernelMeasure(ask, DOC, { sub: at(560) }),
    )
    await afterDebounce()

    expect(result.current.lines).toEqual(['area 6000.000 mm²'])
    const [parts] = measureMock.mock.calls[0]
    expect(parts[0].transform).toEqual(at(160, 0, 10))
  })

  it('reads nothing for a worker refusal rather than writing the refusal into the row', async () => {
    measureMock.mockRejectedValueOnce(new Error('measure unresolved'))
    useAssemblyStore.setState({
      leaves: {
        sub: [{ doc_id: 'doc-left', transform: at(100), visible: true, path: 'left' }],
      },
      parts: { 'sub:body_0': compositePart('left', 0) },
    })
    const ask = { op: 'area' as const, picks: [{ handle: 'sub', partIndex: 0, kind: 'face' as const, index: 0 }] }
    const { result } = renderHook(() =>
      useAssemblyKernelMeasure(ask, DOC, { sub: at(500) }),
    )
    await afterDebounce()

    expect(result.current).toEqual({ pending: false, lines: [] })
  })

  it('fails the row by name when a leaf document cannot be read', async () => {
    loadMock.mockRejectedValue(new Error('missing entry'))
    useAssemblyStore.setState({
      leaves: {
        sub: [{ doc_id: 'doc-gone', transform: at(100), visible: true, path: 'left' }],
      },
      parts: { 'sub:body_0': compositePart('left', 0) },
    })
    const ask = { op: 'area' as const, picks: [{ handle: 'sub', partIndex: 0, kind: 'face' as const, index: 0 }] }
    const { result } = renderHook(() =>
      useAssemblyKernelMeasure(ask, DOC, { sub: at(500) }),
    )
    await afterDebounce()

    expect(result.current.lines).toEqual(['cannot read doc-gone'])
    expect(measureMock).not.toHaveBeenCalled()
  })
})
