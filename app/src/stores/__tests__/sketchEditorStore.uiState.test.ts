import { describe, it, expect, beforeEach } from 'vitest'
import { useSketchEditorStore, useSketchUiStore } from '@/stores/sketchEditorStore'
import { installSketchStoreSetup, resetSketchEditorStore } from './helpers/sketchEditorStoreTestSetup'
import { useEditorState } from '@/hooks/useEditorState'

describe('sketchEditorStore', () => {
  installSketchStoreSetup()

  describe('hover tracking', () => {
    it('setHoveredVertex updates vertex id and position', () => {
      useSketchEditorStore.getState().setHoveredVertex('vertex:S1:L1:start', [5.5, 10.2], null)
      expect(useSketchEditorStore.getState().hoveredVertexId).toBe('vertex:S1:L1:start')
      expect(useSketchEditorStore.getState().hoveredVertexPosition).toEqual([5.5, 10.2])
      expect(useSketchEditorStore.getState().hoveredSnapKind).toBeNull()
    })

    it('setHoveredVertex updates snap kind', () => {
      useSketchEditorStore.getState().setHoveredVertex('vertex:S1:L1:start', [5, 5], 'midpoint')
      expect(useSketchEditorStore.getState().hoveredSnapKind).toBe('midpoint')
    })

    it('setHover updates the hovered query', () => {
      useSketchEditorStore.getState().setHover('entity:S1:L1', null)
      expect(useSketchEditorStore.getState().hoveredSelectionId).toBe('entity:S1:L1')
    })

    it('setHover clears on a null pair', () => {
      useSketchEditorStore.getState().setHover('entity:S1:L1', null)
      useSketchEditorStore.getState().setHover(null, null)
      expect(useSketchEditorStore.getState().hoveredSelectionId).toBeNull()
    })

    it('setHover records the per-primitive hover key with its query', () => {
      useSketchEditorStore.getState().setHover('ex1/b0', 'ex1/b0#edge#2')
      const s = useSketchEditorStore.getState()
      expect(s.hoveredSelectionId).toBe('ex1/b0')
      expect(s.hoveredPickKey).toBe('ex1/b0#edge#2')
    })

    it('setHover clears the pick key with the query', () => {
      useSketchEditorStore.getState().setHover('ex1/b0', 'ex1/b0#edge#2')
      useSketchEditorStore.getState().setHover('ex1/b0', null)
      expect(useSketchEditorStore.getState().hoveredPickKey).toBeNull()
    })

    it('setHoveredConstraintEntities updates constraint-highlighted entities', () => {
      const ids = new Set(['entity:S1:L1', 'entity:S1:L2'])
      useSketchEditorStore.getState().setHoveredConstraintEntities(ids)
      expect(useSketchEditorStore.getState().hoveredConstraintEntityIds).toEqual(ids)
    })

    it('hoveredSnapKind can be path', () => {
      useSketchEditorStore.getState().setHoveredVertex('vertex:S1:L1:start', [5, 5], 'path')
      expect(useSketchEditorStore.getState().hoveredSnapKind).toBe('path')
    })
  })

  describe('pick field (activePickField)', () => {
    it('setActivePickField sets the field being picked', () => {
      useSketchEditorStore.getState().setActivePickField({ featureId: 'Sketch1', field: 'plane' })
      expect(useSketchEditorStore.getState().activePickField).toEqual({ featureId: 'Sketch1', field: 'plane' })
    })

    it('setActivePickField(null) clears the field', () => {
      useSketchEditorStore.getState().setActivePickField({ featureId: 'Sketch1', field: 'plane' })
      useSketchEditorStore.getState().setActivePickField(null)
      expect(useSketchEditorStore.getState().activePickField).toBeNull()
    })

    it('manual activate clears existing normal selection', () => {
      useEditorState.setState({
    normalSelection: new Set(['@something']),
  })
      useSketchEditorStore.getState().setActivePickField({ featureId: 'Sketch1', field: 'plane' })
      expect(useSketchEditorStore.getState().normalSelection.size).toBe(0)
    })

    it('activating a pick field wipes a stray selection and its claims', () => {
      useEditorState.setState({
    normalSelection: new Set(['@ex1/edge/0']),
    selectedPicks: new Map([['@ex1/edge/0', new Set(['ex1#b0#3'])]]),
    selectionDomain: 'body_3d',
  })
      useSketchEditorStore.getState().setActivePickField({ featureId: 'S1', field: 'plane' })
      const s = useSketchEditorStore.getState()
      expect(s.normalSelection.size).toBe(0)
      expect(s.selectedPicks.size).toBe(0)
      expect(s.chipOwnedSelection.size).toBe(0)
    })
  })

  describe('dragSnap', () => {
    beforeEach(resetSketchEditorStore)

    it('starts as null', () => {
      expect(useSketchEditorStore.getState().dragSnap).toBeNull()
    })

    it('setDragSnap stores snap target', () => {
      useSketchEditorStore.getState().setDragSnap({ kind: 'vertex', constraintKind: 'coincident', vertexId: 'vertex:S1:L1:start', position: [3, 4] })
      expect(useSketchEditorStore.getState().dragSnap).toEqual({ kind: 'vertex', constraintKind: 'coincident', vertexId: 'vertex:S1:L1:start', position: [3, 4] })
    })

    it('setDragSnap(null) clears snap target', () => {
      useSketchEditorStore.getState().setDragSnap({ kind: 'vertex', constraintKind: 'coincident', vertexId: 'vertex:S1:L1:start', position: [3, 4] })
      useSketchEditorStore.getState().setDragSnap(null)
      expect(useSketchEditorStore.getState().dragSnap).toBeNull()
    })
  })

  describe('showConstraintTiles', () => {
    it('defaults to true', () => {
      expect(useSketchUiStore.getState().showConstraintTiles).toBe(true)
    })

    it('setShowConstraintTiles flips the flag', () => {
      useSketchUiStore.getState().setShowConstraintTiles(false)
      expect(useSketchUiStore.getState().showConstraintTiles).toBe(false)
      useSketchUiStore.getState().setShowConstraintTiles(true)
      expect(useSketchUiStore.getState().showConstraintTiles).toBe(true)
    })
  })

  describe('openDialog owner', () => {
    it('records the live editingFeatureId as the dialog owner', () => {
      useEditorState.setState({ editingFeatureId: 'F1' })
      useSketchUiStore.getState().openDialog({
        position: [0, 0],
        label: 'Distance',
        onConfirm: () => {},
      })
      expect(useSketchUiStore.getState().pendingDialog?.ownerFeatureId).toBe('F1')

      useSketchUiStore.getState().closeDialog()
      useEditorState.setState({ editingFeatureId: null })
    })

    it('the editor gate rejects a dialog whose owning edit has closed', () => {
      useEditorState.setState({ editingFeatureId: 'F1' })
      useSketchUiStore.getState().openDialog({
        position: [0, 0],
        label: 'Distance',
        onConfirm: () => {},
      })
      useEditorState.setState({ editingFeatureId: null })

      expect(() => useSketchEditorStore.getState().setActiveTool(null))
        .toThrow('[invariant] pendingDialog is owned by')
      useSketchUiStore.getState().closeDialog()
    })
  })

  describe('entityKindMap', () => {
    it('defaults to empty', () => {
      expect(useSketchEditorStore.getState().entityKindMap).toEqual({})
    })

    it('setEntityKindMap stores and replaces the map', () => {
      useSketchEditorStore.getState().setEntityKindMap({ 'entity:f1:c1': 'circle' })
      expect(useSketchEditorStore.getState().entityKindMap).toEqual({ 'entity:f1:c1': 'circle' })
      useSketchEditorStore.getState().setEntityKindMap({})
      expect(useSketchEditorStore.getState().entityKindMap).toEqual({})
    })
  })

})
