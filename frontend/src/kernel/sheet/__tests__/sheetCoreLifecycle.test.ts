// @vitest-environment node
//
// The sheet core follows the whole sketch-package lifecycle (K8): the node
// loader, the bundle adopt and the trap reset must all install the new
// instance's entry. A stale entry pointing into a dead heap is the bug this
// pins.

import { afterAll, describe, expect, it } from 'vitest'
import {
  recognizeSheet,
  setSheetCodesBytes,
  setSheetRecognizeBytes,
  sheetCoreAvailable,
} from '@/kernel/sheet/sheetCore'
import { resetSketchSolverAfterTrap, setSketchSolverLoader } from '@/kernel/features/sketch'
import { loadSolverFresh } from '@/wasm-kernel/loadSolver'
import { loadSheetRecognize } from '@/wasm-kernel/loadSheet'
import { SHEET_MAGIC, SHEET_VERSION } from '@/wasm-kernel/sheetCodec'
import type { SketchSolverBundle } from '@/wasm-kernel/wasmTypes'
import type { SheetFacts } from '@/kernel/sheet/sheetTypes'

function refusal(code: number): Uint8Array {
  const out: number[] = []
  const u32 = (v: number): void => {
    out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff)
  }
  for (const ch of SHEET_MAGIC) out.push(ch.charCodeAt(0))
  out.push(SHEET_VERSION, 0)
  u32(code)
  u32(0)
  u32(0)
  out.push(0, 0)
  u32(0)
  return Uint8Array.from(out)
}

function bundle(code: number): SketchSolverBundle {
  return {
    solve: () => new Uint8Array(),
    topology: () => new Uint8Array(),
    profileLoops: null,
    sheetRecognize: () => refusal(code),
    sheetCodes: null,
    sheetFlatDxf: null,
  }
}

const facts = {
  faces: [],
  edges: [],
  uuids: [],
  edge_uuids: [],
  parent_uuid: [],
  shape_tol: 0,
  imported: false,
  seed: { fixed_face: null, k: 0.44, thickness: null, default_radius: null, rips: [], bend_k: [], previous: { panels: [], bends: [] } },
} as unknown as SheetFacts

describe('sheet core lifecycle', () => {
  afterAll(() => {
    setSketchSolverLoader(loadSolverFresh)
    const real = loadSheetRecognize()
    if (real) setSheetRecognizeBytes(real)
    setSheetCodesBytes(null)
  })

  it('uninstalled, recognizeSheet throws "sheet core not loaded"', () => {
    setSheetRecognizeBytes(null)
    expect(sheetCoreAvailable()).toBe(false)
    expect(() => recognizeSheet(facts)).toThrow(/sheet core not loaded/)
  })

  it('an installed entry is used', () => {
    setSheetRecognizeBytes(bundle(1).sheetRecognize)
    expect(sheetCoreAvailable()).toBe(true)
    const reply = recognizeSheet(facts)
    expect(reply.ok).toBe(false)
    if (!reply.ok) expect(reply.refusal.code).toBe('thickness_mismatch')
  })

  it('the loader installs the new module at boot and after a trap reset', () => {
    setSketchSolverLoader(() => bundle(3))
    let reply = recognizeSheet(facts)
    expect(reply.ok).toBe(false)
    if (!reply.ok) expect(reply.refusal.code).toBe('radius_mismatch')

    // A second loader: the trap reset must take this instance's entry, not the
    // one that was in the facade before.
    let calls = 0
    setSketchSolverLoader(() => {
      const current = calls++
      return bundle(current === 0 ? 1 : 3)
    })
    reply = recognizeSheet(facts)
    if (!reply.ok) expect(reply.refusal.code).toBe('thickness_mismatch')
    expect(resetSketchSolverAfterTrap()).toBe(true)
    reply = recognizeSheet(facts)
    if (!reply.ok) expect(reply.refusal.code).toBe('radius_mismatch')
  })

  it('a trap reset with no loader clears the entry instead of keeping the dead heap', () => {
    setSketchSolverLoader(null)
    setSheetRecognizeBytes(bundle(1).sheetRecognize)
    resetSketchSolverAfterTrap()
    // The browser path clears the facade and reloads later; a stale function
    // must not survive.
    expect(sheetCoreAvailable()).toBe(false)
    expect(() => recognizeSheet(facts)).toThrow(/sheet core not loaded/)
  })
})
