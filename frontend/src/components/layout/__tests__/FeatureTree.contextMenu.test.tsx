// The row's own right-click opens the same context board as its tridot. A row
// without a door (hasRowContextDoor: the Origin row, any other built-in) keeps
// the browser's native menu instead of an empty board.
import { describe, it, expect, beforeEach } from 'vitest'
import { fireEvent } from '@testing-library/react'
import {
  makeCallbacks, renderSidebar, resetStores, setupEditingStore as setupStore,
  builtInFeatures, extrudeFeature, featureRow,
} from './sidebarTestHarness'
import type { PartFeature } from '@/types/cad'

const userPlane: PartFeature = { id: 'p1', kind: 'plane', label: 'bracket base' }
const features = [...builtInFeatures, userPlane, extrudeFeature]

beforeEach(() => {
  resetStores()
})

describe('FeatureTree row right-click', () => {
  it('opens the board of a user plane row, named for the tree surface', () => {
    const callbacks = makeCallbacks()
    setupStore(features)
    renderSidebar(callbacks)

    const event = fireEvent.contextMenu(featureRow('p1'), { clientX: 40, clientY: 200 })
    expect(event).toBe(false)  // preventDefault: no native menu over the row
    expect(callbacks.onRightClick).toHaveBeenCalledWith([40, 200], 'p1', 'tree')
  })

  it('opens the board of a built-in plane row, keyed by its built-in id', () => {
    const callbacks = makeCallbacks()
    setupStore(features)
    renderSidebar(callbacks)

    const event = fireEvent.contextMenu(featureRow('Front'), { clientX: 40, clientY: 120 })
    expect(event).toBe(false)
    expect(callbacks.onRightClick).toHaveBeenCalledWith([40, 120], 'Front', 'tree')
  })

  it('leaves the Origin row to the browser: no board slot acts on a datum point', () => {
    const callbacks = makeCallbacks()
    setupStore(features)
    renderSidebar(callbacks)

    const event = fireEvent.contextMenu(featureRow('Origin'), { clientX: 40, clientY: 40 })
    expect(event).toBe(true)  // not prevented: the native menu stands
    expect(callbacks.onRightClick).not.toHaveBeenCalled()
  })
})
