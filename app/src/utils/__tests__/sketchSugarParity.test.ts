// The rect, n-gon, three-point arc and offset sugar moved from TypeScript to
// the Rust reducer. `sketchSugarParity.golden.json` holds the rows the
// TypeScript appliers wrote from `sketchSugarParityCases.ts` (seeded ids, keys
// sorted) and the warning sentences they printed; the Rust path through the
// same adapters must reproduce them exactly, so the stored numbers, the minted
// id sequence and the constraint order all stay bit for bit. The ten offset
// polygon rows are the exception: their corners used to come from Math.sin/cos,
// whose last bit differs between runners, so the input was not one document on
// every host. Their corners now use plain arithmetic and the rows were
// re-frozen from the Rust path, making them a Rust regression snapshot. That is
// sound because those cases are lines only, where the reducer's correctly
// rounded operations cannot depend on the host.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { setIdSource } from '@/utils/yamlMutations/helpers'
import { seededIdSource } from '@/drive/seededIds'
import {
  applyAddRect, applyAddCenterRect, applyAddNgon, applyAddThreePointArc, applyAddOffset,
} from '@/utils/yamlMutations/sketchSugar'
import { sugarCases, type SugarCase } from './sketchSugarParityCases'
import golden from './sketchSugarParity.golden.json'

interface SugarAppliers {
  applyAddRect: typeof applyAddRect
  applyAddCenterRect: typeof applyAddCenterRect
  applyAddNgon: typeof applyAddNgon
  applyAddThreePointArc: typeof applyAddThreePointArc
  applyAddOffset: typeof applyAddOffset
}

/** The document with every object's keys sorted: the Rust rows come back in
 *  sorted key order, the values are what is compared. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort()
      .map(key => [key, canonical((value as Record<string, unknown>)[key])]))
  }
  return value
}

/** Apply one case with a seeded id source and record the document and the
 *  warning sentences. */
function runCase(appliers: SugarAppliers, c: SugarCase): { after: unknown; warnings: string[] } {
  const doc: PartDoc = structuredClone(c.doc)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  setIdSource(seededIdSource(7))
  try {
    const m = c.mutation
    switch (m.type) {
      case 'add_rect':
        appliers.applyAddRect(doc, m.featureId, m.p0, m.p1, m.p0Ref, m.p1Ref, m.entityIds, m.dimensions)
        break
      case 'add_center_rect':
        appliers.applyAddCenterRect(doc, m.featureId, m.center, m.corner, m.centerRef, m.cornerRef, m.entityIds, m.dimensions)
        break
      case 'add_ngon':
        appliers.applyAddNgon(doc, m.featureId, m.center, m.corner, m.sides, m.cornerRef, m.centerRef, m.entityIds, m.dimensions)
        break
      case 'add_three_point_arc':
        appliers.applyAddThreePointArc(doc, m.featureId, m.start, m.through, m.end, m.startRef, m.endRef, m.entityId)
        break
      case 'apply_offset':
        appliers.applyAddOffset(doc, m.featureId, m.sourceIds, m.distance)
        break
    }
    return { after: canonical(doc), warnings: warn.mock.calls.map(call => String(call[0])) }
  } finally {
    setIdSource(null)
    warn.mockRestore()
  }
}

const appliers: SugarAppliers = {
  applyAddRect, applyAddCenterRect, applyAddNgon, applyAddThreePointArc, applyAddOffset,
}

describe('the Rust sketch sugar matches the TypeScript appliers it replaced', () => {
  beforeEach(() => setIdSource(null))
  afterEach(() => setIdSource(null))

  const cases = sugarCases()
  const expected = golden as Record<string, { after: unknown; warnings: string[] }>

  it('covers every golden case', () => {
    expect(cases.map(c => c.name).sort()).toEqual(Object.keys(expected).sort())
  })

  it.each(cases.map(c => [c.name, c] as const))('%s', (name, c) => {
    const got = runCase(appliers, c)
    expect(got.warnings).toEqual(expected[name].warnings)
    expect(got.after).toEqual(expected[name].after)
  })
})
