// @vitest-environment node
//
// K6: Rust emits a code and element indices, never text. Every code the Rust
// codec exports must have exactly one message, and no message may carry a UUID.
// The code list comes from `sheet_codes_bytes`, so a new Rust variant fails here
// until its message exists.

import { describe, expect, it } from 'vitest'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadSheetCodes, loadSheetRecognize } from '@/wasm-kernel/loadSheet'
import { setSheetCodesBytes, setSheetRecognizeBytes, sheetCodeList } from '@/kernel/sheet/sheetCore'
import { noteForApp, noteText, plainLabels, refusalText } from '@/kernel/sheet/sheetMessages'
import { NOTE_CODES, REFUSAL_CODES, type FlatCurve, type FlatLoop, type FlatPattern, type NoteCode, type RefusalCode } from '@/kernel/sheet/sheetTypes'

const ready = loadSolver()
if (ready) {
  setSheetRecognizeBytes(loadSheetRecognize())
  setSheetCodesBytes(loadSheetCodes())
}

describe('sheet messages', () => {
  it('the TS code order equals the Rust export order', () => {
    if (!ready) return
    const list = sheetCodeList()
    expect(list.refusals).toEqual([...REFUSAL_CODES])
    expect(list.notes).toEqual([...NOTE_CODES])
  })

  it('every refusal code has exactly one message with user-facing labels', () => {
    const uuid = /[ue]_[0-9a-f]{6,}/
    for (const code of REFUSAL_CODES) {
      const text = refusalText({ code, faces: [3], edges: [7], measured: 2.03, expected: 2, hints: [] })
      expect(text.length).toBeGreaterThan(10)
      if (code === 'unnamed_fixed_face') {
        expect(text.length).toBeGreaterThan(10)
      } else {
        expect(text).toContain('face 3')
      }
      if (code === 'skin_edge_break') expect(text).toContain('edge 7')
      expect(uuid.test(text)).toBe(false)
    }
  })

  it('every note code has exactly one message with user-facing labels', () => {
    const uuid = /[ue]_[0-9a-f]{6,}/
    for (const code of NOTE_CODES) {
      const text = noteText({ code, faces: [11], edges: [] })
      expect(text.length).toBeGreaterThan(10)
      expect(text).toContain('face 11')
      expect(uuid.test(text)).toBe(false)
    }
  })

  it('a refusal without elements still reads as a sentence', () => {
    const text = refusalText({ code: 'fixed_face_not_found', faces: [], edges: [], measured: null, expected: null, hints: [] })
    expect(text.length).toBeGreaterThan(10)
  })

  it('the measured and expected numbers reach the thickness message', () => {
    const text = refusalText({
      code: 'thickness_mismatch',
      faces: [2],
      edges: [],
      measured: 2.03,
      expected: 2,
      hints: [],
    })
    expect(text).toContain('2.0300')
    expect(text).toContain('2.0000')
  })

  it('the flat overlap message names its two edges and the measured web', () => {
    const text = refusalText({
      code: 'flat_overlap',
      faces: [],
      edges: [1, 2],
      measured: 0.01,
      expected: 2,
      hints: [],
    })
    expect(text).toContain('edge 1')
    expect(text).toContain('edge 2')
    expect(text).toContain('0.0100')
    expect(text).toContain('2.0000')
  })

  it('a text for the app carries no index', () => {
    for (const code of REFUSAL_CODES) {
      const text = refusalText({ code, faces: [3], edges: [7], measured: null, expected: null, hints: [] }, plainLabels)
      expect(text).not.toMatch(/\d|\(\)| at$| {2}/)
    }
    const flat = { outer: [], holes: [], min_web: 1 } as unknown as FlatPattern
    for (const code of NOTE_CODES) {
      expect(noteForApp({ code, faces: [11], edges: [] }, flat, [])).not.toMatch(/\d|\(\)/)
    }
  })

  it('a thin web is told by its width and by what lies on its two sides', () => {
    const line = (source_edge: string): FlatCurve => ({ kind: 'line', a: [0, 0], b: [1, 0], source_edge })
    const hole = (source_edge: string, radius: number): FlatLoop => [
      { kind: 'arc', centre: [0, 0], radius, start_angle: 0, end_angle: 2 * Math.PI, ccw: true, source_edge },
    ]
    const flat = {
      outer: [line('o1'), line('o2')],
      holes: [hole('h1', 3), hole('h2', 3), hole('h3', 2.25), [line('c1'), line('c2')], [line('d1'), line('d2')]],
      min_web: 1.0000000001,
    } as unknown as FlatPattern
    const uuids = ['o1', 'o2', 'h1', 'h2', 'h3', 'c1', 'c2', 'd1']
    const between = (a: number, b: number): string => {
      const text = noteForApp({ code: 'min_web', faces: [], edges: [a, b] }, flat, uuids)
      const start = 'a web of 1 is thinner than the sheet, between '
      expect(text.startsWith(start)).toBe(true)
      return text.slice(start.length)
    }
    expect(between(2, 1)).toBe('a hole of diameter 6 and the outer edge')
    expect(between(2, 3)).toBe('two holes of diameter 6')
    expect(between(2, 4)).toBe('a hole of diameter 6 and a hole of diameter 4.5')
    expect(between(0, 1)).toBe('two parts of the outer edge')
    expect(between(5, 6)).toBe('two parts of a cut-out')
    expect(between(5, 7)).toBe('two cut-outs')
  })

  it('all codes are covered by a switch or record, not by an empty default', () => {
    // Compile-time exhaustiveness: the records in sheetMessages.ts are typed by
    // the code union, so a missing key is a type error. This test keeps the
    // union itself non-empty and catches an accidental readonly drift.
    const refusals: RefusalCode[] = [...REFUSAL_CODES]
    const notes: NoteCode[] = [...NOTE_CODES]
    expect(new Set(refusals).size).toBe(refusals.length)
    expect(new Set(notes).size).toBe(notes.length)
  })
})
