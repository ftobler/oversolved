// The solve-progress observable and the Worker client that feeds it: the
// running feature and its start time, the same-lane queue, and the rule that
// any reply ends the job whose mark named the feature.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  clearRunningFeature, getSolveProgress, markRunningFeature, resetSolveProgressForTest,
  setSolveQueued, subscribeSolveProgress,
} from '../solveProgress'
import { setSolverWorkerForTest, solveViaWorker, type SolverWorkerLike } from '../solverClient'
import type { SolverWorkerMessage, WorkerInitRequest, WorkerRequest } from '../solverProtocol'

class FakeWorker implements SolverWorkerLike {
  onmessage: ((e: { data: SolverWorkerMessage }) => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  posted: Exclude<WorkerRequest, WorkerInitRequest>[] = []
  postMessage(msg: WorkerRequest): void {
    if (msg.kind === 'init') return
    this.posted.push(msg)
  }
  terminate(): void {}
  reply(res: SolverWorkerMessage): void {
    this.onmessage?.({ data: res })
  }
}

const OK_SOLVE = (id: number): SolverWorkerMessage =>
  ({ id, ok: true, payload: { solve_ms: 1, result: {}, bodies: {} } })
const SUPERSEDED = (id: number): SolverWorkerMessage =>
  ({ id, ok: false, error: 'solve superseded' })
const MARK = (featureId: string): SolverWorkerMessage => ({ kind: 'featureProgress', featureId })

describe('solve progress store', () => {
  beforeEach(resetSolveProgressForTest)

  it('a mark sets the running feature and its start time', () => {
    expect(getSolveProgress()).toEqual({ running: null, queued: false })
    markRunningFeature('feat_a', 1000)
    expect(getSolveProgress()).toEqual({ running: { featureId: 'feat_a', startedAt: 1000 }, queued: false })
    markRunningFeature('feat_b', 2000)
    expect(getSolveProgress().running).toEqual({ featureId: 'feat_b', startedAt: 2000 })
  })

  it('a repeated mark for the same feature keeps its original start time', () => {
    markRunningFeature('feat_a', 1000)
    const first = getSolveProgress().running
    // A heartbeat between two kernel operations inside one feature must not
    // restart the indicator's delay.
    markRunningFeature('feat_a', 5000)
    expect(getSolveProgress().running).toBe(first)
    expect(getSolveProgress().running?.startedAt).toBe(1000)
  })

  it('clearing drops the feature but keeps the queue fact', () => {
    markRunningFeature('feat_a', 1000)
    setSolveQueued(true)
    clearRunningFeature()
    expect(getSolveProgress()).toEqual({ running: null, queued: true })
    setSolveQueued(false)
    expect(getSolveProgress()).toEqual({ running: null, queued: false })
  })

  it('notifies subscribers once per real change and stops after unsubscribe', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeSolveProgress(listener)
    markRunningFeature('feat_a', 1)
    expect(listener).toHaveBeenCalledTimes(1)
    // Same facts, no new objects: nothing to re-render.
    clearRunningFeature()
    clearRunningFeature()
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
    setSolveQueued(true)
    expect(listener).toHaveBeenCalledTimes(2)
    // The snapshot is stable by reference while nothing changes.
    expect(getSolveProgress()).toBe(getSolveProgress())
  })
})

describe('solver client publishes solve progress', () => {
  let fake: FakeWorker

  beforeEach(() => {
    resetSolveProgressForTest()
    setSolverWorkerForTest(() => {
      fake = new FakeWorker()
      return fake
    })
  })

  afterEach(() => {
    setSolverWorkerForTest(null)
    resetSolveProgressForTest()
  })

  it('a feature mark names the running feature and any reply clears it', async () => {
    const pending = solveViaWorker({ id: 'doc' })
    fake.reply(MARK('feat_a'))
    expect(getSolveProgress().running?.featureId).toBe('feat_a')
    fake.reply(OK_SOLVE(fake.posted[0].id))
    await pending
    expect(getSolveProgress().running).toBeNull()
  })

  it('a mark from a superseded job never survives into the next job', async () => {
    const first = solveViaWorker({ id: 'doc' })
    fake.reply(MARK('feat_slow'))
    // The newer solve is submitted; the Worker answers the running one as
    // superseded, which ends its mark before the next job announces itself.
    const second = solveViaWorker({ id: 'doc' })
    expect(getSolveProgress().running?.featureId).toBe('feat_slow')
    fake.reply(SUPERSEDED(fake.posted[0].id))
    await expect(first).rejects.toThrow(/superseded/)
    expect(getSolveProgress().running).toBeNull()
    fake.reply(MARK('feat_next'))
    expect(getSolveProgress().running?.featureId).toBe('feat_next')
    fake.reply(OK_SOLVE(fake.posted[1].id))
    await second
    expect(getSolveProgress().running).toBeNull()
  })

  it('reports a queued solve only while a newer one waits behind a running one', async () => {
    const first = solveViaWorker({ id: 'doc' })
    expect(getSolveProgress().queued).toBe(false)
    const second = solveViaWorker({ id: 'doc' })
    expect(getSolveProgress().queued).toBe(true)
    fake.reply(SUPERSEDED(fake.posted[0].id))
    await expect(first).rejects.toThrow(/superseded/)
    expect(getSolveProgress().queued).toBe(false)
    fake.reply(OK_SOLVE(fake.posted[1].id))
    await second
    expect(getSolveProgress()).toEqual({ running: null, queued: false })
  })

  it('a dropped Worker clears both facts', async () => {
    const pending = solveViaWorker({ id: 'doc' })
    fake.reply(MARK('feat_a'))
    setSolveQueued(true)
    // A crash rejects every in-flight solve and resets the indicator.
    fake.onerror?.(new Error('boom'))
    await expect(pending).rejects.toThrow(/crashed|reset/)
    expect(getSolveProgress()).toEqual({ running: null, queued: false })
  })
})
