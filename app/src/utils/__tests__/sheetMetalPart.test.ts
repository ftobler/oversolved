// The one "this part is sheet metal" fact: the authored Convert decides it,
// not the solve, so the toolbar and the command list answer before a build
// lands. The same module owns the lock reason and the open edit a loss of the
// identity must close.
import { describe, it, expect } from 'vitest'
import {
  NEEDS_SHEET_METAL,
  hasSheetMetal,
  sheetEditToClose,
  sheetMetalGate,
} from '@/utils/sheetMetalPart'
import type { PartFeature } from '@/types/cad'

function feature(id: string, kind: string, suppressed = false): PartFeature {
  return { id, kind, suppressed } as unknown as PartFeature
}

const CONVERT = feature('sm1', 'sheet_metal_start')
const SKETCH = feature('sk1', 'sketch')
const EXTRUDE = feature('ex1', 'extrude')
const FLANGE = feature('fl1', 'sheet_edge_flange')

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
})

describe('sheetMetalGate', () => {
  it('is available on a sheet-metal part', () => {
    expect(sheetMetalGate([SKETCH, CONVERT])).toBe(true)
  })

  it('is the sheet-metal lock on a plain part, and after the Convert is suppressed', () => {
    expect(sheetMetalGate([SKETCH, EXTRUDE])).toBe(NEEDS_SHEET_METAL)
    expect(sheetMetalGate([SKETCH, feature('sm1', 'sheet_metal_start', true)])).toBe(NEEDS_SHEET_METAL)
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

  it('is null with no open edit or a missing row', () => {
    expect(sheetEditToClose(null, [SKETCH, EXTRUDE])).toBeNull()
    expect(sheetEditToClose('gone', [SKETCH, EXTRUDE])).toBeNull()
  })
})
