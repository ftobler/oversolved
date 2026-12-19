// @vitest-environment jsdom
//
// Opening a feature editor by either path (a new add or the tree pencil) lands
// on the same first step: when the kind's first pick field holds nothing, the
// chip is armed, so the very next viewport click goes into the feature instead
// of the user having to click the empty chip first. A re-opened feature that
// already holds picks opens unarmed: its next step is not known.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useEditFeature } from '@/pages/useEditFeature'
import { usePickField } from '@/hooks/usePickField'
import type { PickBatch } from '@/utils/query/pickIntake'

import type { PartDoc, PartFeature } from '@/types/cad'
import { useEditorState } from '@/hooks/useEditorState'
import { useSectionStore, DEFAULT_SECTION_STATE } from '@/stores/sectionStore'

const EMPTY_FILLET: PartFeature = { id: 'fil1', kind: 'fillet', label: 'Fillet 1', fillet: { edges: [], radius: 1 } }
const FILLED_FILLET: PartFeature = {
  id: 'fil2', kind: 'fillet', label: 'Fillet 2',
  fillet: { edges: ['?9;@body_ex1:straightedge'], radius: 2 },
}
const SKETCH_NO_PLANE: PartFeature = { id: 'sk1', kind: 'sketch', label: 'Sketch 1' }
const PLANE_NO_DEFINITION: PartFeature = { id: 'pl1', kind: 'plane', label: 'Plane 1' }
const PLANE_WITH_DEFINITION: PartFeature = {
  id: 'pl2', kind: 'plane', label: 'Plane 2', definition: { mode: 'offset' },
}

function setup(features: PartFeature[], onPickBatch?: (batch: PickBatch) => void) {
  const docRef = { current: { features } as PartDoc }
  const requestSolve = vi.fn()
  // The page's own hand-back for the pick state, so a switch between editors
  // clears the old arm exactly as Part.tsx does.
  const clearPlaneSelection = () => useEditorState.getState().setActivePickField(null)
  const { result } = renderHook(() => {
    const edit = useEditFeature({
      features,
      builtInIds: new Set(),
      startEditSession: vi.fn(),
      commitEditSession: vi.fn(),
      cancelEditSession: vi.fn(),
      docRef,
      requestSolve,
      clearPlaneSelection,
    })
    // The fillet's Edges chip: PickFieldWidget is the same usePickField consumer
    // keyed by the feature id and the field key, so a store arm lights it and
    // routes the next click into the batch.
    usePickField('fil1', 'edges', () => {}, { multi: true, features, onPickBatch })
    return edit
  })
  return { result, requestSolve }
}

beforeEach(() => {
  useEditorState.setState({
    editingFeatureId: null,
    rollbackPosition: null,
    pickBoundary: null,
    activePickField: null,
    modeStack: [],
    normalSelection: new Set(),
    chipOwnedSelection: new Set(),
  })
  useSectionStore.setState({ ...DEFAULT_SECTION_STATE })
})

describe('useEditFeature arms an empty first pick field on open', () => {
  it('arms the edges of a re-opened fillet that holds none', () => {
    const { result } = setup([EMPTY_FILLET])

    act(() => { result.current.enterEditFeature('fil1') })

    expect(useEditorState.getState().editingFeatureId).toBe('fil1')
    expect(useEditorState.getState().activePickField).toMatchObject({
      featureId: 'fil1', field: 'edges', multi: true,
    })
  })

  it('leaves a fillet that already holds an edge unarmed', () => {
    const { result } = setup([FILLED_FILLET])

    act(() => { result.current.enterEditFeature('fil2') })

    expect(useEditorState.getState().editingFeatureId).toBe('fil2')
    expect(useEditorState.getState().activePickField).toBeNull()
    // The edit-reference highlight is derived; opening the editor must not
    // mirror its held picks into the selection.
    expect(useEditorState.getState().normalSelection.size).toBe(0)
    expect(useEditorState.getState().chipOwnedSelection.size).toBe(0)
  })

  it('arms the plane of a sketch that has none when entered through the sketch path', () => {
    const { result } = setup([SKETCH_NO_PLANE])

    act(() => { result.current.enterEditSketch('sk1') })

    expect(useEditorState.getState().activePickField).toMatchObject({
      featureId: 'sk1', field: 'plane',
    })
  })

  it('arms a re-opened user plane that has no definition', () => {
    const { result } = setup([PLANE_NO_DEFINITION])

    act(() => { result.current.enterEditFeature('pl1') })

    expect(useEditorState.getState().editingFeatureId).toBe('pl1')
    expect(useEditorState.getState().activePickField).toMatchObject({
      featureId: 'pl1', field: 'plane',
    })
  })

  it('arms a re-opened empty boolean on its Target field for every operation', () => {
    for (const operation of ['union', 'subtract', 'intersect'] as const) {
      const feature: PartFeature = {
        id: 'bo1', kind: 'boolean', label: 'Boolean 1',
        boolean: { operation, target: '', tools: [] },
      }
      const { result } = setup([feature])

      act(() => { result.current.enterEditFeature('bo1') })

      expect(useEditorState.getState().activePickField, operation).toMatchObject({
        featureId: 'bo1', field: 'target', names: 'body',
      })
    }
  })

  it('arms the Feature source field of a feature-subject mirror', () => {
    const mirror: PartFeature = {
      id: 'mi1', kind: 'mirror', label: 'Mirror 1',
      mirror: { subject: 'feature', source_features: [], plane: '' },
    }
    const { result } = setup([mirror])

    act(() => { result.current.enterEditFeature('mi1') })

    expect(useEditorState.getState().activePickField).toMatchObject({
      featureId: 'mi1', field: 'source_features', multi: true,
    })
  })

  it('leaves a re-opened plane that stores a definition unarmed', () => {
    // The definition's mode decides which chip its editor shows first, so a
    // stored definition is not an empty first field.
    const { result } = setup([PLANE_WITH_DEFINITION])

    act(() => { result.current.enterEditFeature('pl2') })

    expect(useEditorState.getState().editingFeatureId).toBe('pl2')
    expect(useEditorState.getState().activePickField).toBeNull()
  })

  it('does not steal an armed section pick', () => {
    useSectionStore.setState({ ...DEFAULT_SECTION_STATE, enabled: true, picking: true })
    const { result } = setup([EMPTY_FILLET])

    act(() => { result.current.enterEditFeature('fil1') })

    // setActivePickField cancels a section pick, so the auto-arm must skip
    // before it, not cancel the gesture the user just made.
    expect(useSectionStore.getState().picking).toBe(true)
    expect(useEditorState.getState().activePickField).toBeNull()
  })

  it('does not steal a bug report pick', () => {
    const reportField = { featureId: 'bug-report:set-1', field: 'picks', multi: true }
    useEditorState.setState({ activePickField: reportField })
    const { result } = setup([EMPTY_FILLET])

    act(() => { result.current.enterEditFeature('fil1') })

    expect(useEditorState.getState().activePickField).toEqual(reportField)
  })

  it('takes the next edge click as the first edge in one pick batch', () => {
    const edge = '?9;@body_ex1:straightedge'
    const onPickBatch = vi.fn()
    const { result } = setup([EMPTY_FILLET], onPickBatch)

    act(() => { result.current.enterEditFeature('fil1') })
    act(() => { useEditorState.getState().toggleNormalSelection(edge) })

    // The armed field consumes the arrival as a group: an edge click after the
    // editor opened is the fillet's first edge, one batch, one undo entry.
    expect(onPickBatch).toHaveBeenCalledTimes(1)
    expect(onPickBatch).toHaveBeenCalledWith({ add: [edge], remove: [] })
    // A multi field stays armed for the next edge.
    expect(useEditorState.getState().activePickField).toMatchObject({ field: 'edges' })
  })

  it('an edge standing in the selection when the editor opens is not consumed', () => {
    // Arming clears the standing selection (setActivePickField's rule, unchanged
    // from the add path), so the open itself never turns an earlier selection
    // into a feature pick. The next click starts the field.
    const edge = '?9;@body_ex1:straightedge'
    const onPickBatch = vi.fn()
    const { result } = setup([EMPTY_FILLET], onPickBatch)

    act(() => { useEditorState.getState().toggleNormalSelection(edge) })
    act(() => { result.current.enterEditFeature('fil1') })

    expect(useEditorState.getState().activePickField).toMatchObject({ field: 'edges' })
    expect(onPickBatch).not.toHaveBeenCalled()
    expect(useEditorState.getState().normalSelection.size).toBe(0)
  })

  it('opening a filled feature after an empty one does not carry the old arm over', () => {
    const { result } = setup([EMPTY_FILLET, FILLED_FILLET])

    act(() => { result.current.enterEditFeature('fil1') })
    expect(useEditorState.getState().activePickField).toMatchObject({ featureId: 'fil1' })

    act(() => { result.current.enterEditFeature('fil2') })

    expect(useEditorState.getState().editingFeatureId).toBe('fil2')
    expect(useEditorState.getState().activePickField).toBeNull()
  })
})
