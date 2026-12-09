// The release path's source of truth, pinned for every reachable slot rather
// than the one or two the gesture suite exercises: the row list renders
// `previewOrder` while a row is held and the release writes `toIndex` from the
// same slot, so applying that mutation to the committed document must land the
// row exactly where the list showed it. A disagreement here is the ui/doc
// desync the reorder report describes; agreement means the row on screen and
// the stored order are one value.
import { describe, it, expect } from 'vitest'
import { previewOrder } from '@/components/layout/featureDropSlot'
import { applyReorderFeatures } from '@/utils/yamlMutations/featureAdmin'
import type { PartDoc, PartFeature } from '@/types/cad'

const builtins: PartFeature[] = [
  { id: 'Origin', kind: 'origin' },
  { id: 'Top', kind: 'plane' },
  { id: 'Front', kind: 'plane' },
  { id: 'Right', kind: 'plane' },
]

// Everything a row may be: a sketch, an extrude under it and a variable, so the
// move is not only ever tried on one kind.
const authored: PartFeature[] = [
  { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front' },
  { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 10, direction: 'normal' } },
  { id: 'v1', kind: 'variable', variable: { expression: 10 } },
]

const ids = [...builtins, ...authored].map(feature => feature.id)
// The gesture floors every slot here; the built-in rows are not grabbable.
const minSlot = builtins.length

function committedDoc(): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [...builtins, ...authored].map(feature => structuredClone(feature)),
  }
}

function storedOrder(doc: PartDoc): string[] {
  return (doc.features ?? []).map(feature => feature.id)
}

describe('the release mutation writes the previewed order', () => {
  for (const draggedId of authored.map(feature => feature.id)) {
    it(`agrees with the preview at every slot for ${draggedId}`, () => {
      const fromIndex = ids.indexOf(draggedId)
      for (let slot = minSlot; slot <= ids.length; slot++) {
        const previewed = previewOrder(ids, draggedId, slot)
        const doc = committedDoc()
        applyReorderFeatures(doc, draggedId, slot)
        // A slot in the row's own place, or the one right below it, previews the
        // committed order and writes nothing.
        const expected = slot === fromIndex || slot === fromIndex + 1 ? ids : previewed
        expect({ slot, order: storedOrder(doc) }).toEqual({ slot, order: expected })
      }
    })
  }

  it('moves a row one place down only past the next row midpoint, never into a lost drop', () => {
    // The slot just below a row is its own place, so the smallest real downward
    // move skips it: a release in that band is a deliberate no-op. Pinned so a
    // change to the band is a visible decision, and so the order the list shows
    // there (unchanged) is the order the reducer keeps.
    const draggedId = 'sk1'
    const fromIndex = ids.indexOf(draggedId)
    expect(previewOrder(ids, draggedId, fromIndex + 1)).toEqual(ids)
    const doc = committedDoc()
    applyReorderFeatures(doc, draggedId, fromIndex + 2)
    expect(storedOrder(doc)).toEqual(['Origin', 'Top', 'Front', 'Right', 'ex1', 'sk1', 'v1'])
    expect(previewOrder(ids, draggedId, fromIndex + 2)).toEqual(storedOrder(doc))
  })
})
