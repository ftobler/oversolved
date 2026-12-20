// @vitest-environment jsdom
//
// The flat mesh request lifecycle without a viewport or a worker: one request
// per flat body, a repeat on the same key is not re-asked, and a reply the build
// moved past is dropped instead of swapping a stale mesh in.

import { describe, expect, it, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import type { FlatMeshPayload } from '@/kernel/sheet/flatMesh'
import { useFlatMeshes, type UseFlatMeshesInput } from '@/hooks/useFlatMeshes'

const flatMeshViaWorker = vi.fn()
vi.mock('@/kernel/worker/solverClient', () => ({
  flatMeshViaWorker: (partId: string) => flatMeshViaWorker(partId),
}))

function mesh(tag = 0): FlatMeshPayload {
  return {
    positions: new Float32Array([tag, 0, 0]),
    normals: new Float32Array(3),
    indices: new Uint32Array([0, 0, 0]),
    triangle_to_face: Int32Array.from([tag]),
    edges: [],
    edge_to_index: Int32Array.from([]),
    bendLines: [],
    formMarkers: [],
    thickness: 2,
    normal: [0, 0, 1],
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (e: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const features = [{ id: 'sm1', kind: 'sheet_metal_start', sheet_view: 'flat' }]

function input(over: Partial<UseFlatMeshesInput> = {}): UseFlatMeshesInput {
  return {
    features,
    partResults: { body1: { mesh_rev: 'rev1' } },
    sheets: { body1: { start: 'sm1', status: 'tracked' } },
    ...over,
  }
}

beforeEach(() => {
  flatMeshViaWorker.mockReset()
})

describe('useFlatMeshes', () => {
  it('requests a flat body once and exposes the mesh when it lands', async () => {
    const pending = deferred<FlatMeshPayload>()
    flatMeshViaWorker.mockReturnValue(pending.promise)
    const { result } = renderHook(() => useFlatMeshes(input()))
    await waitFor(() => expect(flatMeshViaWorker).toHaveBeenCalledTimes(1))
    expect(flatMeshViaWorker).toHaveBeenCalledWith('body1')
    expect(result.current.pending.has('body1')).toBe(true)
    expect(result.current.meshes.body1).toBeUndefined()

    pending.resolve(mesh(3))
    await waitFor(() => expect(result.current.meshes.body1).toBeDefined())
    expect(result.current.meshes.body1.positions[0]).toBe(3)
    expect(result.current.pending.has('body1')).toBe(false)
    expect(result.current.refusals).toEqual({})
  })

  it('does not re-ask when the same body and key render again', async () => {
    flatMeshViaWorker.mockResolvedValue(mesh(1))
    const { result, rerender } = renderHook(({ value }) => useFlatMeshes(value), {
      initialProps: { value: input() },
    })
    await waitFor(() => expect(result.current.meshes.body1).toBeDefined())
    rerender({ value: input({ partResults: { body1: { mesh_rev: 'rev1' } } }) })
    expect(flatMeshViaWorker).toHaveBeenCalledTimes(1)
  })

  it('drops a reply from a build the body has moved past', async () => {
    const first = deferred<FlatMeshPayload>()
    const second = deferred<FlatMeshPayload>()
    flatMeshViaWorker
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const { result, rerender } = renderHook(({ value }) => useFlatMeshes(value), {
      initialProps: { value: input() },
    })
    await waitFor(() => expect(flatMeshViaWorker).toHaveBeenCalledTimes(1))

    rerender({ value: input({ partResults: { body1: { mesh_rev: 'rev2' } } }) })
    await waitFor(() => expect(flatMeshViaWorker).toHaveBeenCalledTimes(2))

    first.resolve(mesh(1))
    // The stale reply settles nothing: the second request still owns the body.
    await Promise.resolve()
    expect(result.current.meshes.body1).toBeUndefined()
    expect(result.current.pending.has('body1')).toBe(true)

    second.resolve(mesh(2))
    await waitFor(() => expect(result.current.meshes.body1?.positions[0]).toBe(2))
  })

  it('does not request a folded body', async () => {
    flatMeshViaWorker.mockResolvedValue(mesh(1))
    const { result } = renderHook(() => useFlatMeshes(input({
      features: [{ id: 'sm1', kind: 'sheet_metal_start', sheet_view: 'folded' }],
    })))
    await Promise.resolve()
    expect(flatMeshViaWorker).not.toHaveBeenCalled()
    expect(result.current.meshes).toEqual({})
  })

  it('shows a refusal and keeps the body folded', async () => {
    flatMeshViaWorker.mockRejectedValue(new Error('the sheet has no recognized flat yet'))
    const { result } = renderHook(() => useFlatMeshes(input()))
    await waitFor(() => expect(result.current.refusals.body1).toBe('the sheet has no recognized flat yet'))
    expect(result.current.meshes.body1).toBeUndefined()
    expect(result.current.pending.has('body1')).toBe(false)
  })

  it('requests nothing when disabled', async () => {
    flatMeshViaWorker.mockResolvedValue(mesh(1))
    renderHook(() => useFlatMeshes(input({ enabled: false })))
    await Promise.resolve()
    expect(flatMeshViaWorker).not.toHaveBeenCalled()
  })
})
