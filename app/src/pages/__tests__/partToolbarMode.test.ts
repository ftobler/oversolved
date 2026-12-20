// The toolbar's mode rules, without React: the open edit decides the tab, and
// the part's authored Convert decides whether the Sheet tab is home at rest.
import { describe, it, expect } from 'vitest'
import {
  evaluatedToolbarMode,
  openEditMode,
} from '@/pages/partToolbarMode'
import type { PartFeature } from '@/types/cad'

function feature(id: string, kind: string, suppressed = false, extra: Record<string, unknown> = {}): PartFeature {
  return { id, kind, suppressed, ...extra } as unknown as PartFeature
}

const CONVERT = feature('sm1', 'sheet_metal_start')
const SKETCH = feature('sk1', 'sketch')
const EXTRUDE = feature('ex1', 'extrude')
const PLANE = feature('pl1', 'plane')
const END = feature('end1', 'sheet_metal_end', false, { sheet_metal_end: { start: '@sm1', result: 'bent' } })

describe('openEditMode', () => {
  it('is null when no feature is open', () => {
    expect(openEditMode(undefined)).toBeNull()
  })

  it('is sketch for a sketch edit', () => {
    expect(openEditMode(SKETCH)).toBe('sketch')
  })

  it('is sheet for every sheet feature kind', () => {
    expect(openEditMode(feature('sm1', 'sheet_metal_start'))).toBe('sheet')
    expect(openEditMode(feature('fl1', 'sheet_edge_flange'))).toBe('sheet')
    expect(openEditMode(feature('sb1', 'sheet_bend'))).toBe('sheet')
    expect(openEditMode(feature('sm2', 'sheet_metal_end'))).toBe('sheet')
  })

  it('is feature for a general feature or a plane edit', () => {
    expect(openEditMode(EXTRUDE)).toBe('feature')
    expect(openEditMode(PLANE)).toBe('feature')
  })
})

describe('evaluatedToolbarMode', () => {
  it('is feature with no edit and no sheet', () => {
    expect(evaluatedToolbarMode(undefined, [SKETCH, EXTRUDE])).toBe('feature')
  })

  it('lets a sketch edit win over a sheet part', () => {
    expect(evaluatedToolbarMode(SKETCH, [SKETCH, CONVERT])).toBe('sketch')
  })

  it('is sheet while a sheet feature edit is open', () => {
    expect(evaluatedToolbarMode(CONVERT, [SKETCH])).toBe('sheet')
  })

  it('is sheet at rest when a non-suppressed Convert exists', () => {
    expect(evaluatedToolbarMode(undefined, [SKETCH, CONVERT])).toBe('sheet')
  })

  it('is feature when the only Convert is suppressed', () => {
    expect(evaluatedToolbarMode(undefined, [SKETCH, feature('sm1', 'sheet_metal_start', true)]))
      .toBe('feature')
  })

  it('stays feature for an extrude edit on a plain part', () => {
    expect(evaluatedToolbarMode(EXTRUDE, [SKETCH, EXTRUDE])).toBe('feature')
  })

  it('is feature at rest after an End closes the Convert', () => {
    expect(evaluatedToolbarMode(undefined, [SKETCH, CONVERT, END])).toBe('feature')
    expect(evaluatedToolbarMode(END, [SKETCH, CONVERT, END])).toBe('sheet')
    expect(evaluatedToolbarMode(undefined, [SKETCH, CONVERT, END, feature('sm2', 'sheet_metal_start')]))
      .toBe('sheet')
  })

  it('is sheet for an extrude edit on a sheet part', () => {
    expect(evaluatedToolbarMode(EXTRUDE, [SKETCH, CONVERT, EXTRUDE])).toBe('sheet')
  })

  // The scan is the whole authored feature list, in order: a Convert in front
  // of the sketch still makes the part sheet metal, so the rollback bar's
  // position (and feature order generally) cannot hide the identity.
  it('reads a Convert anywhere in the feature list as sheet metal', () => {
    expect(evaluatedToolbarMode(undefined, [CONVERT, SKETCH])).toBe('sheet')
  })
})
