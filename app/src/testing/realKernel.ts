// The shared provisioning gate for the drawing suites that need the real
// kernel. Each suite loads its packages at module scope and passes the set it
// needs as `deps`: a package it does not list stays optional (sectionViewReal
// only installs the document engine when it is present). Locally a missing
// package skips the suite; under KERNEL_PROVISIONED=1 the named guard fails
// with the setup command instead, so a provisioned job cannot skip green on a
// partial kernel load.

import { describe, expect, it } from 'vitest'

export type RealKernelPackage = 'oc' | 'solver' | 'docWasm'

export interface RealKernelDeps {
  oc?: unknown
  solver?: unknown
  docWasm?: unknown
}

export interface RealKernelOptions {
  deps: RealKernelDeps
  // Packages the suite needs. Defaults to every key present in `deps`, so a
  // suite that omits docWasm keeps it optional.
  needs?: readonly RealKernelPackage[]
  // A suite's own env opt-in (the HLR bench's HLR_BENCH=1): false skips it
  // regardless of the kernel, while the provisioning guard still runs.
  enabled?: boolean
}

export interface RealKernelStatus {
  ready: boolean
  missing: string[]
}

const DEPENDENCY_ORDER: readonly RealKernelPackage[] = ['oc', 'solver', 'docWasm']

const MISSING_MESSAGE: Record<RealKernelPackage, string> = {
  oc: 'oc: OCC.js absent - run `npm run occ:install` or `just install-occ`',
  solver: 'solveBytes: Rust sketch solver WASM absent - run `just wasm`',
  docWasm: 'docWasm: document engine WASM absent - run `just wasm`',
}

export function realKernelStatus(
  deps: RealKernelDeps,
  needs?: readonly RealKernelPackage[],
): RealKernelStatus {
  const required = needs ?? DEPENDENCY_ORDER.filter(name => deps[name] !== undefined)
  const missing = required.filter(name => !deps[name]).map(name => MISSING_MESSAGE[name])
  return { ready: missing.length === 0, missing }
}

export interface RealKernelHooks {
  suite(name: string, body: () => void): void
  skip(name: string, body: () => void): void
  guard(name: string, body: () => void): void
}

const provisionedJob = !!process.env.KERNEL_PROVISIONED

const vitestHooks: RealKernelHooks = {
  suite: (name, body) => { describe(name, body) },
  skip: (name, body) => { describe.skip(name, body) },
  guard: (name, body) => {
    it.runIf(provisionedJob)(name, body)
  },
}

export function createDescribeReal(
  hooks: RealKernelHooks,
  provisioned: boolean,
): (name: string, options: RealKernelOptions, body: () => void) => void {
  return (name, options, body) => {
    const status = realKernelStatus(options.deps, options.needs)
    if (provisioned) {
      hooks.guard(`${name}: has the kernel provisioning the suite needs`, () => {
        expect(status.missing, status.missing.join('\n')).toEqual([])
      })
    }
    if (status.ready && options.enabled !== false) hooks.suite(name, body)
    else hooks.skip(name, body)
  }
}

export const describeReal = createDescribeReal(vitestHooks, provisionedJob)
