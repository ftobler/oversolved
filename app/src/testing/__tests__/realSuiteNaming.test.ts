// @vitest-environment node
//
// The *Real naming convention, enforced. Every suite that imports the OCC
// loader instantiates a WASM kernel (or at least needs one installed), and
// vitest.config.ts, the docs and the skip guards all key on the suffix: a
// missing OCC.js is a skip for a *Real suite and a failure for a provisioned
// job. A kernel-backed suite under a plain name hides that contract and, worse,
// invites a reader to assume it covers an unprovisioned checkout.
//
// This guard is a ratchet on the convention itself: any test file importing
// `loadOcc` must end in `Real.test.ts`. Pure cases in a mixed file stay in the
// plain file, and the kernel half moves to the Real one.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, it, expect } from 'vitest'

const SRC = join(process.cwd(), 'src')
// This file's own sample imports would flag it; it imports no kernel.
const SELF = 'realSuiteNaming.test.ts'

function testFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...testFiles(path))
    else if (/\.test\.tsx?$/.test(entry.name)) out.push(path)
  }
  return out
}

// A named import of loadOcc from the loader module, across line breaks.
const OCC_IMPORT = /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"][^'"]*loadOcc['"]/g

function importsLoadOcc(text: string): boolean {
  for (const match of text.matchAll(OCC_IMPORT)) {
    const names = match[1].split(',').map(part => part.trim().replace(/^type\s+/, '').split(' as ')[0])
    if (names.includes('loadOcc')) return true
  }
  return false
}

const REAL_KERNEL_IMPORT = /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"][^'"]*realKernel['"]/g

function importsDescribeReal(text: string): boolean {
  for (const match of text.matchAll(REAL_KERNEL_IMPORT)) {
    const names = match[1].split(',').map(part => part.trim().replace(/^type\s+/, '').split(' as ')[0])
    if (names.includes('describeReal')) return true
  }
  return false
}

// The drawing suites' hand-rolled gates were migrated to the shared helper;
// this scan keeps a new one from slipping back in. The allowlist holds the
// document-engine-only suites (not kernel-backed) and the two env-gated
// benches, which each own a legitimate non-kernel skip.
const DRAWING_SUITE_DIRS = [
  join(SRC, 'drawing/__tests__'),
  join(SRC, 'kernel/drawing/__tests__'),
]
const EXTRA_DRAWING_SUITES = [join(SRC, 'utils/__tests__/drawingDxfRoundTrip.test.ts')]
const GATE_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {
  'drawing/__tests__/engine.test.ts': ['const describeWasm = wasm ? describe : describe.skip'],
  'drawing/__tests__/session.test.ts': ['const describeWasm = wasm ? describe : describe.skip'],
  'drawing/__tests__/persist.test.ts': ['const describeWasm = wasm ? describe : describe.skip'],
  'drawing/__tests__/linearDimensionTextOutside.test.ts': ['const describeWasm = wasm ? describe : describe.skip'],
  'drawing/__tests__/drawingCommands.test.ts': ['const describeWasm = wasm ? describe : describe.skip'],
  'drawing/__tests__/drawingMutationFuzz.test.ts': ['const describeWasm = wasm ? describe : describe.skip'],
  'drawing/__tests__/drawingBench.test.ts': ["const run = process.env.DRAWING_BENCH === '1' && docWasm ? it : it.skip"],
  'drawing/__tests__/snapshotBench.test.ts': ['const describeBench = wasm && enabled ? describe : describe.skip'],
}
const HANDROLLED_GATE = /\b(?:describe|it)\.skip(?:If)?\b|\bconst\s+\w+\s*=\s*[^\n]*\?\s*(?:describe|it)\s*:\s*(?:describe|it)\.skip\b|\bKERNEL_PROVISIONED\b|\bFUZZ_REQUIRE_REAL\b/

function gateOffenders(relativePath: string, text: string): string[] {
  const allowed = new Set(GATE_ALLOWLIST[relativePath] ?? [])
  return text.split('\n')
    .map(line => line.trim())
    .filter(line => HANDROLLED_GATE.test(line) && !allowed.has(line))
}

function drawingSuiteFiles(): string[] {
  const files = DRAWING_SUITE_DIRS.flatMap(testFiles)
  for (const extra of EXTRA_DRAWING_SUITES) {
    if (existsSync(extra)) files.push(extra)
  }
  return files
}

describe('the *Real suite naming convention', () => {
  it('names every test file that imports loadOcc with a Real suffix', () => {
    const offenders: string[] = []
    for (const path of testFiles(SRC)) {
      if (path.endsWith(SELF)) continue
      if (!importsLoadOcc(readFileSync(path, 'utf8'))) continue
      if (!/Real\.test\.tsx?$/.test(path)) offenders.push(relative(process.cwd(), path))
    }
    expect(offenders, 'kernel-backed suites must be named *Real.test.ts').toEqual([])
  })

  it('sees the loader imports it is guarding', () => {
    // A regex that matched nothing would pass the guard vacuously.
    const sample = 'import { loadOcc, occInstalled } from "@/kernel/occ/loadOcc"\n'
    expect(importsLoadOcc(sample)).toBe(true)
    expect(importsLoadOcc('import { occInstalled } from "@/kernel/occ/loadOcc"\n')).toBe(false)
  })

  it('routes every kernel-backed drawing suite through describeReal', () => {
    const offenders: string[] = []
    for (const path of drawingSuiteFiles()) {
      if (!/Real\.test\.tsx?$/.test(path) && !EXTRA_DRAWING_SUITES.includes(path)) continue
      if (!importsDescribeReal(readFileSync(path, 'utf8'))) offenders.push(relative(SRC, path))
    }
    expect(offenders, 'kernel-backed drawing suites must use describeReal from testing/realKernel').toEqual([])
  })

  it('rejects a hand-rolled gate in the drawing suites', () => {
    const offenders: string[] = []
    for (const path of drawingSuiteFiles()) {
      const relativePath = relative(SRC, path)
      for (const line of gateOffenders(relativePath, readFileSync(path, 'utf8'))) {
        offenders.push(`${relativePath}: ${line}`)
      }
    }
    expect(offenders, 'drawing suites must get their kernel gate from testing/realKernel').toEqual([])
  })

  it('sees the gates and helper imports it is guarding', () => {
    const sample = 'const describeReal = oc && solveBytes ? describe : describe.skip\n'
    expect(gateOffenders('drawing/__tests__/sample.test.ts', sample)).toHaveLength(1)
    expect(gateOffenders('drawing/__tests__/sample.test.ts', "describe.skipIf(!oc)('x', () => {})\n")).toHaveLength(1)
    expect(gateOffenders('drawing/__tests__/sample.test.ts', 'process.env.KERNEL_PROVISIONED\n')).toHaveLength(1)
    expect(gateOffenders(
      'drawing/__tests__/engine.test.ts',
      'const describeWasm = wasm ? describe : describe.skip\n',
    )).toEqual([])
    expect(importsDescribeReal('import { describeReal } from "@/testing/realKernel"\n')).toBe(true)
    expect(importsDescribeReal('import { describe } from "vitest"\n')).toBe(false)
  })
})
