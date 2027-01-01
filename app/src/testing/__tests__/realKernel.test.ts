// @vitest-environment node
//
// The shared provisioning gate's own contract: a provisioned job fails by name
// when a required package is missing, an unprovisioned checkout skips, and an
// optional package is never part of the gate.

import { describe, expect, it } from 'vitest'
import {
  createDescribeReal,
  realKernelStatus,
  type RealKernelHooks,
  type RealKernelOptions,
} from '@/testing/realKernel'

interface Recorded {
  suites: string[]
  skips: string[]
  guards: Array<{ name: string; body: () => void }>
}

function fakeHooks(recorded: Recorded): RealKernelHooks {
  return {
    suite: (name, body) => { recorded.suites.push(name); body() },
    skip: name => { recorded.skips.push(name) },
    guard: (name, body) => { recorded.guards.push({ name, body }) },
  }
}

function emptyRecorded(): Recorded {
  return { suites: [], skips: [], guards: [] }
}

function run(
  provisioned: boolean,
  options: RealKernelOptions,
): { recorded: Recorded; bodyCalls: number } {
  const recorded = emptyRecorded()
  const describeWith = createDescribeReal(fakeHooks(recorded), provisioned)
  let bodyCalls = 0
  describeWith('sample suite', options, () => { bodyCalls++ })
  return { recorded, bodyCalls }
}

describe('the real kernel provisioning gate', () => {
  it('fails a provisioned job on missing OCC with the setup command', () => {
    const { recorded, bodyCalls } = run(true, { deps: { oc: null, solver: {} } })
    expect(recorded.guards).toHaveLength(1)
    expect(recorded.guards[0].name).toContain('sample suite')
    expect(recorded.skips).toEqual(['sample suite'])
    expect(recorded.suites).toEqual([])
    expect(bodyCalls).toBe(0)
    expect(() => recorded.guards[0].body()).toThrow(/just install-occ/)
  })

  it('names the solver and document engine setup commands in the guard', () => {
    const solver = run(true, { deps: { oc: {}, solver: null, docWasm: {} } })
    expect(() => solver.recorded.guards[0].body()).toThrow(/just wasm/)
    const docWasm = run(true, { deps: { oc: {}, solver: {}, docWasm: null } })
    expect(() => docWasm.recorded.guards[0].body()).toThrow(/just wasm/)
  })

  it('runs the suite and passes its guard when every required package is present', () => {
    const { recorded, bodyCalls } = run(true, {
      deps: { oc: {}, solver: {}, docWasm: {} },
    })
    expect(recorded.guards).toHaveLength(1)
    expect(() => recorded.guards[0].body()).not.toThrow()
    expect(recorded.suites).toEqual(['sample suite'])
    expect(recorded.skips).toEqual([])
    expect(bodyCalls).toBe(1)
  })

  it('keeps an unprovisioned checkout skipping with no active guard', () => {
    const { recorded, bodyCalls } = run(false, { deps: { oc: null, solver: null } })
    expect(recorded.guards).toEqual([])
    expect(recorded.skips).toEqual(['sample suite'])
    expect(recorded.suites).toEqual([])
    expect(bodyCalls).toBe(0)
  })

  it('treats an omitted package as optional and an explicit requirement as checked', () => {
    expect(realKernelStatus({ oc: {}, solver: {} })).toEqual({ ready: true, missing: [] })
    expect(realKernelStatus({ oc: {}, solver: {}, docWasm: null }).missing).toHaveLength(1)
    expect(realKernelStatus({ oc: {}, solver: {}, docWasm: null }, ['oc', 'solver']).ready).toBe(true)
  })

  it('skips an enabled-false suite even when the kernel is ready', () => {
    const { recorded, bodyCalls } = run(true, {
      deps: { oc: {}, solver: {} },
      enabled: false,
    })
    expect(recorded.suites).toEqual([])
    expect(recorded.skips).toEqual(['sample suite'])
    expect(bodyCalls).toBe(0)
  })
})
