// Projection jobs ride the Worker actor on their own lane. A solve never
// supersedes a projection and a projection never supersedes a solve, because a
// projection builds an ephemeral part and neither touches the live solve
// generation. A newer projection does replace a queued one. The reply transfers
// its DVP buffers zero-copy.

import { describe, it, expect, vi } from 'vitest'
import { handleProjectViewsRequest, projectViewsTransferables, WorkerActor } from '../solverWorker'
import { setSolverWorkerForTest, projectViewsViaWorker, type SolverWorkerLike } from '../solverClient'
import type { ProjectViewsRequest, SolverWorkerMessage, WorkerRequest } from '../solverProtocol'
import type { ProjectViewsResult } from '../../drawing/types'

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

const REQUEST: ProjectViewsRequest = {
  id: 1,
  kind: 'projectViews',
  spec: { id: 'part' },
  generation: 'gen-1',
  frames: [],
  anchors: [{ query: '?q' }],
  unitScale: 1,
}

describe('projection lane', () => {
  it('a solve submitted while a projection runs does not supersede it', async () => {
    const actor = new WorkerActor()
    const gate = deferred()
    let projectionCtx: { superseded: boolean } | null = null
    actor.submit({
      lane: 'projection',
      run: async (ctx) => {
        projectionCtx = ctx
        await gate.promise
      },
    })
    await flush()
    expect(projectionCtx).not.toBeNull()

    const solveGate = deferred()
    actor.submit({ lane: 'solve', run: () => solveGate.promise })
    expect(projectionCtx!.superseded).toBe(false)
    gate.resolve()
    await flush()
    solveGate.resolve()
    await flush()
  })

  it('a projection submitted while a solve runs does not supersede the solve', async () => {
    const actor = new WorkerActor()
    const gate = deferred()
    let solveCtx: { superseded: boolean } | null = null
    actor.submit({
      lane: 'solve',
      run: async (ctx) => {
        solveCtx = ctx
        await gate.promise
      },
    })
    await flush()
    expect(solveCtx).not.toBeNull()

    actor.submit({ lane: 'projection', run: async () => {} })
    expect(solveCtx!.superseded).toBe(false)
    gate.resolve()
    await flush()
  })

  it('a resolve-only job shares the lane and supersedes a queued full projection', async () => {
    // Pinned today's behaviour: both are `projectViews`, so the newer one drops
    // the queued full job. The step-6 host must not queue a resolve-only job
    // behind a full projection (documented in solverClient.projectViewsViaWorker).
    const actor = new WorkerActor()
    const gate = deferred()
    actor.submit({ lane: 'projection', run: () => gate.promise })
    await flush()

    const fullSuperseded = vi.fn()
    const runOrder: string[] = []
    actor.submit({
      lane: 'projection',
      run: async () => { runOrder.push('full') },
      onSuperseded: fullSuperseded,
    })
    actor.submit({
      lane: 'projection',
      run: async () => { runOrder.push('resolve-only') },
      onSuperseded: vi.fn(),
    })
    expect(fullSuperseded).toHaveBeenCalledTimes(1)
    gate.resolve()
    await flush()
    expect(runOrder).toEqual(['resolve-only'])
  })

  it('a newer projection replaces the queued one, and a solve does not', async () => {
    const actor = new WorkerActor()
    const gate = deferred()
    actor.submit({ lane: 'projection', run: () => gate.promise })
    await flush()

    const onSuperseded = vi.fn()
    actor.submit({ lane: 'projection', run: async () => {}, onSuperseded })
    // A solve landing behind it leaves the queued projection alone.
    actor.submit({ lane: 'solve', run: async () => {} })
    expect(onSuperseded).not.toHaveBeenCalled()

    // A newer projection replaces its own lane's queued job.
    actor.submit({ lane: 'projection', run: async () => {}, onSuperseded: vi.fn() })
    expect(onSuperseded).toHaveBeenCalledTimes(1)
    gate.resolve()
    await flush()
  })
})

describe('handleProjectViewsRequest', () => {
  it('echoes the generation and transfers one buffer per frame', async () => {
    const projections: Uint8Array[] = [new Uint8Array([1, 2]), new Uint8Array([3])]
    const result: ProjectViewsResult = {
      projections,
      resolutions: [{ query: '?q', status: 'resolved', minted: '?q' }],
      notes: [],
      errors: [],
      ms: 4,
    }
    const project = vi.fn(async () => result)
    const res = await handleProjectViewsRequest(REQUEST, project)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.generation).toBe('gen-1')
    expect(res.projections).toHaveLength(2)
    expect(res.resolutions).toEqual(result.resolutions)
    expect(projectViewsTransferables(res)).toEqual(projections.map((bytes) => bytes.buffer))
  })

  it('carries per-frame errors and transfers only the successful buffers', async () => {
    const good = new Uint8Array([1, 2])
    const result: ProjectViewsResult = {
      projections: [good, null],
      resolutions: [],
      notes: [],
      errors: [{ frame: 1, code: 'projection-failed', message: 'view 1: bad frame' }],
      ms: 3,
    }
    const res = await handleProjectViewsRequest(REQUEST, async () => result)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.errors).toEqual(result.errors)
    expect(projectViewsTransferables(res)).toEqual([good.buffer])
  })

  it('surfaces an absent OCC kernel as a refusal', async () => {
    const res = await handleProjectViewsRequest(REQUEST, async () => null)
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.error).toContain('OCC.js unavailable')
  })
})

describe('projectViewsViaWorker', () => {
  class FakeWorker implements SolverWorkerLike {
    onmessage: ((e: { data: SolverWorkerMessage }) => void) | null = null
    onerror: ((e: unknown) => void) | null = null
    posted: Exclude<WorkerRequest, { kind: 'init'; occLog: boolean }>[] = []
    terminate(): void {}
    postMessage(msg: WorkerRequest): void {
      if (msg.kind === 'init') return
      this.posted.push(msg)
    }
    reply(res: SolverWorkerMessage): void { this.onmessage?.({ data: res }) }
  }

  it('posts the job and resolves its buffers and resolutions', async () => {
    const fake = new FakeWorker()
    setSolverWorkerForTest(() => fake)
    try {
      const pending = projectViewsViaWorker({ id: 'part' }, 'gen-2', [], [{ query: '?q' }], 25.4)
      expect(fake.posted).toHaveLength(1)
      const request = fake.posted[0]
      expect(request).toMatchObject({ kind: 'projectViews', generation: 'gen-2', unitScale: 25.4 })
      const bytes = new Uint8Array([9, 8])
      fake.reply({
        id: request.id,
        ok: true,
        generation: 'gen-2',
        projections: [bytes],
        resolutions: [{ query: '?q', status: 'unresolved' }],
        ms: 2,
      })
      const reply = await pending
      expect(reply?.generation).toBe('gen-2')
      expect(reply?.projections[0]).toBe(bytes)
      expect(reply?.notes).toEqual([])
    } finally {
      setSolverWorkerForTest(null)
    }
  })
})
