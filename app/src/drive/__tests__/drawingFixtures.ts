// Shared drawing fixtures for the drive suites. Kept out of the `.test.ts`
// naming so vitest does not collect it as a suite.

import { loadPartDoc } from '@/persistence/docSchema'
import type { PartDoc } from '@/types/cad'
import { plateWithHole } from '@/kernel/drawing/__tests__/projectTestUtils'
import type { DrawingScriptStep } from '../headlessDrawing'

export function boxHolePart(): PartDoc {
  const loaded = loadPartDoc(plateWithHole(10), { name: 'box-hole' })
  if (!loaded.ok) throw new Error(loaded.error.message)
  return loaded.doc
}

export function goldenSources(): Map<string, PartDoc> {
  return new Map([['part-1', boxHolePart()]])
}

export function goldenSteps(): DrawingScriptStep[] {
  const field = (name: string, value: string) => ({
    mutation: { type: 'set_title_block_field', target: '@s1', field: name, value },
  })
  return [
    field('title', 'A&B Bracket'),
    field('number', 'DWG-001'),
    field('revision', 'A'),
    field('material', 'Steel'),
    field('drawn_by', 'AB'),
    field('checked_by', 'CD'),
    field('subtitle', 'Left hand'),
    field('surface_finish', 'Ra 3.2'),
    field('approved_by', 'EF'),
    field('tolerances', 'ISO 2768-mK'),
    { mutation: { type: 'add_base_view', id: 'v1', sheet: '@s1', source: { doc_id: 'part-1', kind: 'part' }, orientation: { named: 'front' }, at: [160, 180] } },
    { mutation: { type: 'add_projected_view', id: 'v2', parent: '@v1', from: 'above', offset: 90 } },
    { mutation: { type: 'add_projected_view', id: 'v3', parent: '@v1', from: 'right', offset: 100 } },
    { mutation: { type: 'add_base_view', id: 'v4', sheet: '@s1', source: { doc_id: 'part-1', kind: 'part' }, orientation: { named: 'iso' }, at: [330, 180] } },
    { mutation: { type: 'add_text', id: 'n1', attach: { view: '@v1' }, at: [-40, -30], text: 'DEBURR ALL EDGES' } },
  ]
}
