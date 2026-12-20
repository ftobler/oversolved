// The one "this part is sheet metal" fact: the authored Convert decides it,
// not the solve, so the toolbar and the command list answer before a build
// lands. The same module owns the lock reason and the open edit a loss of the
// identity must close.
import { describe, it, expect } from 'vitest'
import {
  NEEDS_SHEET_METAL,
  hasSheetMetal,
  isEndedSheetMetal,
  sheetEditToClose,
  sheetMetalGate,
} from '@/utils/sheetMetalPart'
import type { PartFeature } from '@/types/cad'

function feature(id: string, kind: string, suppressed = false, extra: Record<string, unknown> = {}): PartFeature {
  return { id, kind, suppressed, ...extra } as unknown as PartFeature
}

const CONVERT = feature('sm1', 'sheet_metal_start')
const SKETCH = feature('sk1', 'sketch')
const EXTRUDE = feature('ex1', 'extrude')
const FLANGE = feature('fl1', 'sheet_edge_flange')
const END = feature('end1', 'sheet_metal_end', false, { sheet_metal_end: { start: '@sm1', result: 'bent' } })
const END_EMPTY = feature('end1', 'sheet_metal_end', false, { sheet_metal_end: { start: '', result: 'bent' } })

describe('hasSheetMetal', () => {
  it('reads a live Convert out of the feature list', () => {
    expect(hasSheetMetal([SKETCH, CONVERT])).toBe(true)
  })

  it('ignores a suppressed Convert, which tracks no sheet', () => {
    expect(hasSheetMetal([SKETCH, feature('sm1', 'sheet_metal_start', true)])).toBe(false)
  })

  it('is false on a part with no Convert', () => {
    expect(hasSheetMetal([SKETCH, EXTRUDE])).toBe(false)
  })

  it('ends with an End that names its Convert, or the only live one when empty', () => {
    expect(hasSheetMetal([SKETCH, CONVERT, END])).toBe(false)
    expect(hasSheetMetal([SKETCH, CONVERT, END_EMPTY])).toBe(false)
    // A suppressed End does not close tracking; a later Convert starts fresh.
    expect(hasSheetMetal([SKETCH, CONVERT, feature('end1', 'sheet_metal_end', true, {
      sheet_metal_end: { start: '@sm1', result: 'bent' },
    })])).toBe(true)
    expect(hasSheetMetal([SKETCH, CONVERT, END, feature('sm2', 'sheet_metal_start')])).toBe(true)
    // An End naming another Convert leaves this one live.
    expect(hasSheetMetal([SKETCH, CONVERT, feature('sm2', 'sheet_metal_start'),
      feature('end2', 'sheet_metal_end', false, { sheet_metal_end: { start: '@sm2', result: 'flat' } })])).toBe(true)
    expect(isEndedSheetMetal([SKETCH, CONVERT, END])).toBe(true)
    expect(isEndedSheetMetal([SKETCH, CONVERT, END, feature('sm2', 'sheet_metal_start')])).toBe(false)
    expect(isEndedSheetMetal([SKETCH, CONVERT])).toBe(false)
    expect(isEndedSheetMetal([SKETCH, EXTRUDE])).toBe(false)
  })
})

describe('sheetMetalGate', () => {
  it('is available on a sheet-metal part', () => {
    expect(sheetMetalGate([SKETCH, CONVERT])).toBe(true)
  })

  it('is the sheet-metal lock on a plain part, and after the Convert is suppressed', () => {
    expect(sheetMetalGate([SKETCH, EXTRUDE])).toBe(NEEDS_SHEET_METAL)
    expect(sheetMetalGate([SKETCH, feature('sm1', 'sheet_metal_start', true)])).toBe(NEEDS_SHEET_METAL)
    expect(sheetMetalGate([SKETCH, CONVERT, END])).toBe(NEEDS_SHEET_METAL)
  })

  it('reports the same words the toolbar tooltip uses', () => {
    expect(NEEDS_SHEET_METAL).toBe('needs a sheet metal part')
  })
})

describe('sheetEditToClose', () => {
  it('keeps a sheet edit on a part that is still sheet metal', () => {
    expect(sheetEditToClose('fl1', [SKETCH, CONVERT, FLANGE])).toBeNull()
  })

  it('closes a sheet feature edit once the Convert is gone or suppressed', () => {
    expect(sheetEditToClose('fl1', [SKETCH, FLANGE])).toBe('fl1')
    expect(sheetEditToClose('fl1', [SKETCH, feature('sm1', 'sheet_metal_start', true), FLANGE])).toBe('fl1')
  })

  it('leaves an edit that is not a sheet feature alone', () => {
    expect(sheetEditToClose('sk1', [SKETCH, EXTRUDE])).toBeNull()
  })

  it('keeps the End editor open while its Convert row exists', () => {
    expect(sheetEditToClose('end1', [SKETCH, CONVERT, END])).toBeNull()
    expect(sheetEditToClose('end1', [SKETCH, feature('sm1', 'sheet_metal_start', true), END]))
      .toBe('end1')
  })

  it('is null with no open edit or a missing row', () => {
    expect(sheetEditToClose(null, [SKETCH, EXTRUDE])).toBeNull()
    expect(sheetEditToClose('gone', [SKETCH, EXTRUDE])).toBeNull()
  })
})
