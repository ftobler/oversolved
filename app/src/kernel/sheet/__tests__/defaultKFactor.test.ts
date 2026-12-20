// @vitest-environment node
//
// The app's default K-factor mirrors sheet-core's DEFAULT_K_FACTOR through the
// WASM code-list export, and flatSeed uses it when the caller names no K.

import { describe, expect, it } from 'vitest'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadSheetCodes } from '@/wasm-kernel/loadSheet'
import { setSheetCodesBytes, sheetCodeList } from '@/kernel/sheet/sheetCore'
import { flatSeed } from '@/kernel/sheet/recognizeBody'
import { DEFAULT_K_FACTOR } from '@/kernel/sheet/defaultKFactor'

const ready = loadSolver()
if (ready) setSheetCodesBytes(loadSheetCodes())

describe('the default K-factor', () => {
  it('is 0.5 and is the seed flatSeed builds without an explicit K', () => {
    expect(DEFAULT_K_FACTOR).toBe(0.5)
    expect(flatSeed('u_fixed').k).toBe(DEFAULT_K_FACTOR)
  })

  it('equals the Rust default K-factor exported by sheet-core', () => {
    if (!ready) return
    expect(sheetCodeList().default_k).toBe(DEFAULT_K_FACTOR)
  })
})
