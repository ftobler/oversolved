// The corpus table: every row of the plan's fixture table exists, with a status
// and either an expected outcome or a precise pending reason. A row cannot be
// silently dropped; moving one from pending to ready is a deliberate edit here
// and in the recognition suite.

import { describe, expect, it } from 'vitest'
import { SHEET_FIXTURES } from '@/kernel/sheet/__fixtures__/sheetParts'

// The plan's table, in its order. The names are the fixture ids.
const PLAN_ROWS = [
  'plate',
  'l90',
  'u',
  'z',
  'l60',
  'l135',
  'hem180',
  'l90Hole',
  'coplanarPanels',
  'thicknessEntered',
  'tubeRolled',
  'coneRolled',
  'wedge',
  'countersink',
  'overlap',
  'uGapEqualsT',
  'splitBend',
  'bsplineBend',
  'wrapCut',
  'postFormHole',
  'straddleHole',
  'cornerRound',
  'skinFillet',
  'bevelSide',
  'dimple',
  'dimpleTouchesBend',
  'louver',
  'closedBox',
  'sphereCorners',
  'boxWithGaps',
  'panelThickness203',
  'bentThickness203',
  'twoTabs',
  'partialFlange',
]

const READY = [
  'plate',
  'l90',
  'u',
  'z',
  'l60',
  'l135',
  'hem180',
  'l90Hole',
  'coplanarPanels',
  'thicknessEntered',
  'tubeRolled',
  'coneRolled',
  'wedge',
  'uGapEqualsT',
  'cornerRound',
  'skinFillet',
  'dimple',
  'dimpleTouchesBend',
  'louver',
  'closedBox',
  'boxWithGaps',
  'panelThickness203',
  'bentThickness203',
  'twoTabs',
  'partialFlange',
]

describe('the sheet fixture table', () => {
  it('has every plan row exactly once', () => {
    expect(SHEET_FIXTURES.map(f => f.name)).toEqual(PLAN_ROWS)
    expect(new Set(PLAN_ROWS).size).toBe(PLAN_ROWS.length)
  })

  it('marks exactly the ready rows ready', () => {
    const ready = SHEET_FIXTURES.filter(f => f.status === 'ready').map(f => f.name)
    expect(ready).toEqual(READY)
  })

  it('gives every pending row a reason and every ready row an expected outcome', () => {
    for (const row of SHEET_FIXTURES) {
      expect(row.expected).toBeDefined()
      if (row.status === 'pending') {
        expect(row.reason, `${row.name} needs a reason`).toBeTruthy()
        expect((row.reason ?? '').length, `${row.name} reason too short`).toBeGreaterThan(20)
      }
      expect(row.width).toBeGreaterThan(0)
      expect(row.thickness).toBeGreaterThan(0)
    }
  })
})
