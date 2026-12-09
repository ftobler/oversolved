// The reported sequence, driven through the real row gesture and the real
// document session: a sketch with an extrude under it, the extrude dragged
// above the sketch (the build fails), then dragged back below it. The release
// must write exactly the order the list previewed, and a refused drop in
// between must leave neither a half-applied order nor a live preview for the
// next gesture to measure against.
//
// The gesture's own suite pins the slot rule in isolation; this one closes the
// loop to the document, which is the only way to see a preview/commit split.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from '@testing-library/react'
import {
  makeCallbacks, renderSidebar, resetStores, setupRollbackStore, layoutFeatureRows,
  pressRow, movePointer, releasePointer, builtInFeatures, featureRow,
} from './sidebarTestHarness'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { createDocSession, type DocSession } from '@/session/DocSession'
import { createFakeSolveScheduler } from '@/session/__tests__/fakeSolveScheduler'
import { MutationRefusal } from '@/utils/yamlMutations/helpers'
import type { PartDoc, Mutation, SketchData } from '@/types/cad'

const BUILTIN_IDS = new Set(builtInFeatures.map(feature => feature.id))

function upstreamDoc(extrudeAboveSketch = false): PartDoc {
  const sketch = { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front' }
  const extrude = { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 10, direction: 'normal' } }
  const authored = extrudeAboveSketch ? [extrude, sketch] : [sketch, extrude]
  return {
    version: 1,
    kind: 'part',
    features: [...builtInFeatures.map(f => ({ ...f })), ...authored],
  } as PartDoc
}

// Two sketches where the second projects from the first: the reducer refuses
// every move that would put the consumer at or before its source.
function projectingDoc(): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [
      ...builtInFeatures.map(f => ({ ...f })),
      {
        id: 'sk1', kind: 'sketch', plane: '@builtin_plane_top',
        entities: [{ id: 'l1', kind: 'line' }],
        initial: { l1: [0, 0, 10, 0] },
      },
      {
        id: 'sk2', kind: 'sketch', plane: '@builtin_plane_front',
        entities: [{ id: 'p1', kind: 'point' }],
        initial: { p1: [1, 1] },
        constraints: [{ id: 'proj_p1', kind: 'projection', target: '$p1', source: '@sk1/l1' }],
      },
      { id: 'sk3', kind: 'sketch', plane: '@builtin_plane_right' },
    ],
  } as PartDoc
}

// A document session with a fake solver: the solve itself is not this file's
// subject, only what the release writes.
function mountSession(initial: PartDoc) {
  const cell: { current: PartDoc | null } = { current: structuredClone(initial) }
  const solveResults: { current: Record<string, SketchData> } = { current: {} }
  const session: DocSession = createDocSession({
    cloneDoc: source => structuredClone(source),
    doc: { get: () => cell.current, set: next => { cell.current = next } },
    solve: createFakeSolveScheduler<PartDoc>(),
    solveResults: { get: () => solveResults.current, set: next => { solveResults.current = next } },
    editorFacts: () => {
      const state = useEditorState.getState()
      return { editingFeatureId: state.editingFeatureId, rollbackPosition: state.rollbackPosition }
    },
    dirtyFacts: () => ({ dirty: false, saves: 0, savedHash: null }),
  })
  const publish = () => {
    const features = cell.current?.features ?? []
    usePartEditorStore.getState().publishSession({
      doc: cell.current, features: [...features], undoStack: [], redoStack: [],
    })
  }
  return { cell, session, publish }
}

// The doc's authored rows in document order.
function storedOrder(cell: { current: PartDoc | null }): string[] {
  return (cell.current?.features ?? [])
    .map(feature => feature.id)
    .filter(id => !BUILTIN_IDS.has(id))
}

// The authored rows as the tree renders them right now.
function renderedOrder(): string[] {
  return [...document.querySelectorAll('.feature-item')]
    .map(el => el.getAttribute('data-oversolved-handle') ?? '')
    .map(handle => handle.replace('tree:feature:', ''))
    .filter(id => id !== '' && !BUILTIN_IDS.has(id))
}

// The rows are laid out 40px apart from y = 0; the built-in block ends at 160
// and the bar is parked at the end, so row index and slot index agree.
function reflow() {
  vi.restoreAllMocks()
  layoutFeatureRows()
}

beforeEach(() => {
  resetStores()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the release writes the order the list previewed', () => {
  it('up above the sketch and back below it leave the stored order equal to the rows', () => {
    const initial = upstreamDoc()
    const { cell, session, publish } = mountSession(initial)
    const dispatched: Mutation[] = []
    setupRollbackStore([...initial.features!], null)
    publish()
    renderSidebar(makeCallbacks({
      onMutation: (mutation: Mutation) => {
        dispatched.push(mutation)
        session.execute(mutation)
        publish()
      },
    }))
    layoutFeatureRows()

    // Move the extrude above the sketch and let go.
    pressRow(featureRow('ex1'), { clientY: 260 })
    movePointer(10)
    expect(renderedOrder()).toEqual(['ex1', 'sk1'])
    releasePointer(10)
    expect(dispatched).toEqual([{ type: 'reorder_features', featureId: 'ex1', toIndex: 4 }])
    expect(storedOrder(cell)).toEqual(['ex1', 'sk1'])
    expect(renderedOrder()).toEqual(storedOrder(cell))

    // Move it back below the sketch in the fresh layout.
    reflow()
    pressRow(featureRow('ex1'), { clientY: 180 })
    movePointer(340)
    expect(renderedOrder()).toEqual(['sk1', 'ex1'])
    releasePointer(340)
    expect(dispatched).toEqual([
      { type: 'reorder_features', featureId: 'ex1', toIndex: 4 },
      { type: 'reorder_features', featureId: 'ex1', toIndex: 6 },
    ])
    expect(storedOrder(cell)).toEqual(['sk1', 'ex1'])
    expect(renderedOrder()).toEqual(storedOrder(cell))
  })

  it('a refused drop leaves the committed order and no preview behind for the next gesture', () => {
    const initial = projectingDoc()
    const { cell, session, publish } = mountSession(initial)
    const dispatched: Mutation[] = []
    const refusals: string[] = []
    setupRollbackStore([...initial.features!], null)
    publish()
    renderSidebar(makeCallbacks({
      onMutation: (mutation: Mutation) => {
        dispatched.push(mutation)
        try {
          session.execute(mutation)
        } catch (e) {
          if (!(e instanceof MutationRefusal)) throw e
          refusals.push(e.message)
        }
        publish()
      },
    }))
    layoutFeatureRows()

    // sk1 dragged below sk2 would put sk2's projection at a later source.
    pressRow(featureRow('sk1'), { clientY: 180 })
    movePointer(240)  // slot 6: below sk2, above sk3
    expect(renderedOrder()).toEqual(['sk2', 'sk1', 'sk3'])
    releasePointer(240)

    expect(refusals).toEqual([
      'cannot move sketch 1 below sketch 2: sketch 2 projects line 1 (a sketch can only project earlier sketches)',
    ])
    expect(storedOrder(cell)).toEqual(['sk1', 'sk2', 'sk3'])
    expect(renderedOrder()).toEqual(['sk1', 'sk2', 'sk3'])
    expect(document.querySelector('.features-list')).not.toHaveClass('features-list--dragging')
    expect(featureRow('sk1')).not.toHaveClass('dragging')

    // The next gesture measures the committed layout, not the refused preview:
    // sk3 to the first user slot must write slot 4, and the stored order agrees.
    reflow()
    pressRow(featureRow('sk3'), { clientY: 260 })
    movePointer(10)
    expect(renderedOrder()).toEqual(['sk3', 'sk1', 'sk2'])
    releasePointer(10)
    expect(dispatched.at(-1)).toEqual({ type: 'reorder_features', featureId: 'sk3', toIndex: 4 })
    expect(storedOrder(cell)).toEqual(['sk3', 'sk1', 'sk2'])
  })

  it('a release that never arrives cannot leave the tree showing an order the document does not hold', () => {
    // The report's shape: the extrude sits above the sketch after the failed
    // move, and the user drags it back down. If the pointer stream is lost on
    // the way (the window loses focus), the list would keep rendering the
    // preview order under a document that still holds the committed one, and the
    // next click would either commit that preview or snap it away. The page
    // losing the pointer abandons the gesture instead, so the two never differ.
    const moved = upstreamDoc(true)
    const { cell, session, publish } = mountSession(moved)
    const dispatched: Mutation[] = []
    setupRollbackStore([...moved.features!], null)
    publish()
    renderSidebar(makeCallbacks({
      onMutation: (mutation: Mutation) => {
        dispatched.push(mutation)
        session.execute(mutation)
        publish()
      },
    }))
    layoutFeatureRows()

    pressRow(featureRow('ex1'), { clientY: 180 })
    movePointer(340)  // preview: the extrude below the sketch, where the user wants it
    expect(renderedOrder()).toEqual(['sk1', 'ex1'])
    expect(storedOrder(cell)).toEqual(['ex1', 'sk1'])

    act(() => { window.dispatchEvent(new Event('blur')) })
    expect(renderedOrder()).toEqual(['ex1', 'sk1'])
    expect(renderedOrder()).toEqual(storedOrder(cell))

    // A click after the abandon is only a click: no stale preview is committed.
    pressRow(featureRow('ex1'), { clientY: 180 })
    releasePointer(180)
    expect(dispatched).toEqual([])
    expect(storedOrder(cell)).toEqual(['ex1', 'sk1'])
  })

  it('a release in the row own slot dispatches nothing and leaves the stored order alone', () => {
    const initial = upstreamDoc()
    const { cell, session, publish } = mountSession(initial)
    const dispatched: Mutation[] = []
    setupRollbackStore([...initial.features!], null)
    publish()
    renderSidebar(makeCallbacks({
      onMutation: (mutation: Mutation) => {
        dispatched.push(mutation)
        session.execute(mutation)
        publish()
      },
    }))
    layoutFeatureRows()

    pressRow(featureRow('ex1'), { clientY: 260 })
    movePointer(275)  // the slot just below the extrude, where it already is
    releasePointer(275)

    expect(dispatched).toEqual([])
    expect(storedOrder(cell)).toEqual(['sk1', 'ex1'])
    expect(renderedOrder()).toEqual(['sk1', 'ex1'])
  })
})
