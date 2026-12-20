// @vitest-environment node
//
// The SHT1 wire: the golden input bytes are the same file the Rust codec test
// reads, and the reply decoder is exercised on a hand-built refusal. The Ok
// reply path is covered by the real recognition suite.

import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeSheetCodes, decodeSheetReply, encodeSheetInput, SHEET_MAGIC, SHEET_VERSION } from '../sheetCodec'
import type { SheetFacts } from '@/kernel/sheet/sheetTypes'

const DIR = join(__dirname, '../../../../sheet-core/tests/fixtures')
const WRITE = process.env.SHEET_CODEC_WRITE === '1'
const facts = JSON.parse(readFileSync(join(DIR, 'codec_golden.json'), 'utf8')) as SheetFacts

function refusalBytes(code: number, faces: number[]): Uint8Array {
  const out: number[] = []
  const push = (...b: number[]): void => {
    out.push(...b)
  }
  const u32 = (v: number): void => {
    push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff)
  }
  for (const ch of SHEET_MAGIC) push(ch.charCodeAt(0))
  push(SHEET_VERSION, 0)
  u32(code)
  u32(faces.length)
  for (const f of faces) u32(f)
  u32(0)
  push(0, 0)
  u32(0)
  return Uint8Array.from(out)
}

describe('sheet codec', () => {
  it('encodes the golden input byte for byte', () => {
    const bytes = encodeSheetInput(facts)
    const path = join(DIR, 'codec_golden.bin')
    if (WRITE) {
      writeFileSync(path, bytes)
      return
    }
    if (!existsSync(path)) throw new Error(`missing ${path}; regenerate with SHEET_CODEC_WRITE=1`)
    const golden = new Uint8Array(readFileSync(path))
    expect(Buffer.from(bytes).equals(Buffer.from(golden))).toBe(true)
  })

  it('starts with the magic and version the Rust decoder checks', () => {
    const bytes = encodeSheetInput(facts)
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe(SHEET_MAGIC)
    expect(bytes[4]).toBe(SHEET_VERSION)
  })

  it('decodes a refusal reply', () => {
    const reply = decodeSheetReply(refusalBytes(1, [2, 9]))
    expect(reply.ok).toBe(false)
    if (!reply.ok) {
      expect(reply.refusal.code).toBe('thickness_mismatch')
      expect(reply.refusal.faces).toEqual([2, 9])
      expect(reply.refusal.edges).toEqual([])
      expect(reply.refusal.measured).toBeNull()
    }
  })

  it('decodes the exported code lists', () => {
    const out: number[] = []
    const u32 = (v: number): void => {
      out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff)
    }
    u32(2)
    u32(1)
    u32(3)
    u32(1)
    u32(8)
    const kBytes = new Uint8Array(8)
    new DataView(kBytes.buffer).setFloat64(0, 0.5, true)
    out.push(...kBytes)
    const list = decodeSheetCodes(Uint8Array.from(out))
    expect(list.refusals).toEqual(['thickness_mismatch', 'radius_mismatch'])
    expect(list.notes).toEqual(['hole_straddles_bend'])
    expect(list.default_k).toBe(0.5)
  })

  it('a wrong magic or version is a codec error', () => {
    const bytes = encodeSheetInput(facts)
    bytes[0] = 'X'.charCodeAt(0)
    expect(() => decodeSheetReply(bytes)).toThrow(/SHT1/)
    const wrong = encodeSheetInput(facts)
    wrong[4] = 9
    expect(() => decodeSheetReply(wrong)).toThrow(/version 9/)
  })
})
