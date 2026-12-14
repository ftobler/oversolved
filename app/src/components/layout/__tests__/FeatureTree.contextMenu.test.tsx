// The row's own right-click opens the same context board as its tridot on
// every row, the Origin included. Both gestures name the row and the tree
// surface, so the page builds one board from one rule.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent } from '@testing-library/react'
import {
  makeCallbacks, renderSidebar, resetStores, setupEditingStore as setupStore,
  builtInFeatures, extrudeFeature, featureRow, sketchFeature,
} from './sidebarTestHarness'
import { buildContextMenu } from '@/pages/buildContextMenu'
import type { BuildContextMenuCallbacks, ContextMenuSurface } from '@/pages/buildContextMenu'
import type { PartFeature } from '@/types/cad'

const userPlane: PartFeature = { id: 'p1', kind: 'plane', label: 'bracket base' }
const features = [...builtInFeatures, userPlane, sketchFeature, extrudeFeature]

const builtInIds = new Set(builtInFeatures.map(feature => feature.id))

function noopCallbacks(): BuildContextMenuCallbacks {
  return {
    onRebuild: () => {},
    onRemoveDanglingContent: () => {},
    onToggleVisibility: () => {},
    onToggleSuppression: () => {},
    onExitSketch: () => {},
    onDeleteFeature: () => {},
    onDeletePart: () => {},
    onRequestRename: () => {},
    onAlignToFace: () => {},
    onNormalToPlane: () => {},
    onAlignCameraToSketchPlane: () => {},
    onSetPartColorPopover: () => {},
    onToggleConstraintTiles: () => {},
    onExportPart: () => {},
    onSetVisibility: () => {},
    onSetSuppression: () => {},
    onDeleteTargets: () => {},
    onNewSketchOnPlane: () => {},
    onFreezeProjection: () => {},
  }
}

// The board the page would build from one opener's arguments. Labels and
// disabled flags are the whole visible menu, so comparing this pair proves
// the two gestures land on one board.
function boardSlots(
  featureId: string,
  surface: ContextMenuSurface,
  activeSketchFeatureId: string | undefined,
  rowFeatures: PartFeature[],
) {
  return buildContextMenu({
    pos: [0, 0],
    targetId: featureId,
    targetPartId: null,
    hoveredSelectionId: null,
    hoveredFaceNormal: null,
    hoveredFaceCenter: null,
    selectedNormalTarget: null,
    surface,
    features: rowFeatures,
    visibleFeatures: new Set(rowFeatures.map(feature => feature.id)),
    activeSketchFeatureId,
    showConstraintTiles: true,
    partLabels: {},
    builtInIds,
    visibleParts: undefined,
    hasDanglingContent: () => false,
    projectedTargetIds: [],
    visibilityTargets: null,
    suppressionTargets: null,
    deleteTargets: null,
    colorTargets: null,
  }, noopCallbacks()).items.map(item => ({ label: item.label, disabled: item.disabled === true }))
}

function clickDots(id: string) {
  const dots = featureRow(id).querySelector('.feature-context-btn')
  expect(dots).toBeTruthy()
  fireEvent.click(dots!)
}

function rightClickRow(id: string) {
  fireEvent.contextMenu(featureRow(id), { clientX: 40, clientY: 200 })
}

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

  it('opens the Origin board from its right-click, keyed by its built-in id', () => {
    const callbacks = makeCallbacks()
    setupStore(features)
    renderSidebar(callbacks)

    const event = fireEvent.contextMenu(featureRow('Origin'), { clientX: 40, clientY: 40 })
    expect(event).toBe(false)
    expect(callbacks.onRightClick).toHaveBeenCalledWith([40, 40], 'Origin', 'tree')
  })
})

describe('FeatureTree row menu parity', () => {
  // One row per kind the tree can show: the Origin, a built-in plane, a user
  // plane, a sketch, an extrude, a suppressed feature and the row being edited.
  // Every row now has both openers, so each pair must land on the same labels
  // and disabled flags.
  const cases: Array<{
    name: string
    feature: PartFeature
    editingFeatureId?: string
    activeSketchFeatureId?: string
  }> = [
    { name: 'Origin', feature: builtInFeatures[0] },
    { name: 'built-in plane', feature: builtInFeatures[1] },
    { name: 'user plane', feature: userPlane },
    { name: 'sketch', feature: sketchFeature },
    { name: 'extrude', feature: extrudeFeature },
    { name: 'suppressed feature', feature: { ...extrudeFeature, suppressed: true } },
    { name: 'row being edited', feature: sketchFeature, editingFeatureId: 'sk1', activeSketchFeatureId: 'sk1' },
  ]

  it.each(cases)('$name: tridot and right-click open the same board', ({ feature, editingFeatureId, activeSketchFeatureId }) => {
    const onRightClick = vi.fn()
    const callbacks = makeCallbacks({ onRightClick })
    const rowFeatures = features.some(f => f.id === feature.id)
      ? features.map(f => (f.id === feature.id ? feature : f))
      : [...features, feature]
    setupStore(rowFeatures, editingFeatureId ?? null)
    renderSidebar(callbacks)

    clickDots(feature.id)
    expect(onRightClick).toHaveBeenCalledTimes(1)
    const fromDots = onRightClick.mock.calls[0]
    onRightClick.mockClear()
    rightClickRow(feature.id)
    expect(onRightClick).toHaveBeenCalledTimes(1)
    const fromRightClick = onRightClick.mock.calls[0]

    // Both name the same row and the tree surface; only the pointer position
    // differs.
    expect(fromDots.slice(1)).toEqual([feature.id, 'tree'])
    expect(fromRightClick.slice(1)).toEqual([feature.id, 'tree'])

    const dotsBoard = boardSlots(fromDots[1]!, fromDots[2]!, activeSketchFeatureId, rowFeatures)
    const rightBoard = boardSlots(fromRightClick[1]!, fromRightClick[2]!, activeSketchFeatureId, rowFeatures)
    expect(dotsBoard).toEqual(rightBoard)
  })

  it('leaves only Rebuild live on the Origin board', () => {
    const board = boardSlots('Origin', 'tree', undefined, features)
    expect(board.map(item => item.label)).toEqual([
      'New Sketch', 'Normal to', 'Rebuild', 'Show', 'Suppress', 'Rename', 'Delete',
    ])
    expect(board.filter(item => !item.disabled).map(item => item.label)).toEqual(['Rebuild'])
  })
})
