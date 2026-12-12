/**
 * Asserts that the per-entity hook and Zustand store state follow the
 * low-overhead subscription patterns introduced in fix-frontend-store-subscriptions.
 */
import { describe, it, expect } from 'vitest'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'

describe('test_no_functions_in_store', () => {
  it('sketchEditorStore state does not contain onMutation, onRebuild, or onExitSketch', () => {
    const state = useSketchEditorStore.getState() as unknown as Record<string, unknown>
    expect('onMutation' in state).toBe(false)
    expect('onRebuild' in state).toBe(false)
    expect('onExitSketch' in state).toBe(false)
  })
})

// Every pointer move tears the previous hover down before applying the new one,
// and the teardown runs once per registered body. A setter that writes
// unconditionally turns each of those into a store notification delivered to every
// subscriber in the scene, which is quadratic in the size of the model. The hover
// setters must therefore leave the state object untouched when nothing changed --
// zustand skips the notification entirely in that case.
describe('hover setters do not notify when nothing changed', () => {
  function countNotifications(run: () => void): number {
    let notifications = 0
    const unsubscribe = useSketchEditorStore.subscribe(() => { notifications++ })
    try { run() } finally { unsubscribe() }
    return notifications
  }

  it('setHoveredFaceGeometry is silent on a repeated clear', () => {
    const s = useSketchEditorStore.getState()
    s.setHoveredFaceGeometry(null, null)
    expect(countNotifications(() => {
      for (let i = 0; i < 50; i++) s.setHoveredFaceGeometry(null, null)
    })).toBe(0)
  })

  it('setHoveredFaceGeometry is silent when the same coordinates are re-sent', () => {
    const s = useSketchEditorStore.getState()
    s.setHoveredFaceGeometry([0, 0, 1], [1, 2, 3])
    // A freshly built tuple holding the same numbers is the same hover.
    expect(countNotifications(() => s.setHoveredFaceGeometry([0, 0, 1], [1, 2, 3]))).toBe(0)
    expect(countNotifications(() => s.setHoveredFaceGeometry([0, 1, 0], [1, 2, 3]))).toBe(1)
    s.setHoveredFaceGeometry(null, null)
  })

  it('setHoveredVertex is silent on a repeated clear and fires on a real change', () => {
    const s = useSketchEditorStore.getState()
    s.setHoveredVertex(null, null, null)
    expect(countNotifications(() => {
      for (let i = 0; i < 50; i++) s.setHoveredVertex(null, null, null)
    })).toBe(0)
    expect(countNotifications(() => s.setHoveredVertex('v1', [3, 4], null))).toBe(1)
    expect(countNotifications(() => s.setHoveredVertex('v1', [3, 4], null))).toBe(0)
    s.setHoveredVertex(null, null, null)
  })

  it('setHover is silent on a repeated clear and fires once for a real pair', () => {
    // The hover path tears the pair down before re-applying it
    // (clearAllHover -> setHover(null, null)), so an unguarded write would wake
    // every subscriber on every move, exactly like the vertex setter above.
    const s = useSketchEditorStore.getState()
    s.setHover(null, null)
    expect(countNotifications(() => {
      for (let i = 0; i < 50; i++) s.setHover(null, null)
    })).toBe(0)
    expect(countNotifications(() => s.setHover('ex1/b0', 'ex1/b0#edge#2'))).toBe(1)
    expect(countNotifications(() => s.setHover('ex1/b0', 'ex1/b0#edge#2'))).toBe(0)
    // Only the pick key moving (two primitives sharing one query) still notifies.
    expect(countNotifications(() => s.setHover('ex1/b0', 'ex1/b0#edge#3'))).toBe(1)
    s.setHover(null, null)
  })
})
