// @vitest-environment node
//
// The real-WASM entry beside the other solver entries: `sheet_recognize_bytes`
// accepts the checked-in facts and returns Ok or a refusal as data. Skips on a
// fresh checkout with no `just wasm` build.

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeSheetReply, encodeSheetInput } from '../sheetCodec'
import { loadSheetRecognize } from '../loadSheet'
import type { SheetFacts } from '@/kernel/sheet/sheetTypes'

const DIR = join(__dirname, '../../../../sheet-core/tests/fixtures')

function loadFacts(name: string): SheetFacts {
  return JSON.parse(readFileSync(join(DIR, `${name}.facts.json`), 'utf8')) as SheetFacts
}

// The nodejs package instantiates synchronously, so no async loader is needed.
const recognize = loadSheetRecognize()

describe.skipIf(recognize === null)('sheet_recognize_bytes (real WASM)', () => {
  it('recognizes the checked-in plate facts', () => {
    const reply = decodeSheetReply(recognize!(encodeSheetInput(loadFacts('plate'))))
    expect(reply.ok).toBe(true)
    if (reply.ok) {
      expect(reply.model.panels).toHaveLength(1)
      expect(reply.flat.area).toBeCloseTo(6000, 6)
    }
  })

  it('returns a thickness refusal as data, not a throw', () => {
    const reply = decodeSheetReply(recognize!(encodeSheetInput(loadFacts('thicknessEntered'))))
    expect(reply.ok).toBe(false)
    if (!reply.ok) {
      expect(reply.refusal.code).toBe('thickness_mismatch')
      expect(reply.refusal.measured).toBeCloseTo(2, 9)
    }
  })

  it('a corrupt buffer throws a codec error', () => {
    expect(() => recognize!(Uint8Array.from([1, 2, 3, 4, 5]))).toThrow()
  })
})
