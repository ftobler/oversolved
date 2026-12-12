// @vitest-environment jsdom
//
// The viewer options store is a projection of the open document's `view` block
// plus the browser-only orbit preference. The pure projection has its own
// tests in `utils/__tests__/viewOptions.test.ts`; here the wiring is pinned:
// the defaults, the projection from a document, separate documents, dispatch
// through the editor, and the undo round trip.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { backendBundle } from '@/adapters/backend'
import { DEFAULT_VIEW_PREFERENCES } from '@/adapters/preferences'
import type { AssemblyDoc, PartDoc } from '@/types/cad'
import { DEFAULT_DOCUMENT_VIEW } from '@/utils/viewOptions'
import { applyPortedMutation } from '@/session/partMutationBridge'
import {
  setViewOptionDispatcher,
  syncViewOptionsFromPreferences,
  toViewPreferences,
  useViewOptionsStore,
} from '@/stores/viewOptionsStore'

function reset(overrides: Partial<ReturnType<typeof useViewOptionsStore.getState>> = {}): void {
  setViewOptionDispatcher(null)
  useViewOptionsStore.setState({
    ...DEFAULT_DOCUMENT_VIEW,
    orbit_around_cursor: DEFAULT_VIEW_PREFERENCES.orbit_around_cursor,
    collisionDebug: false,
    shaderProbe: false,
    docBench: false,
    curvatureAutoRange: null,
    ...overrides,
  })
}

function partDoc(view?: PartDoc['view']): PartDoc {
  return { version: 10, kind: 'part', features: [], ...(view !== undefined && { view }) }
}

describe('view options store', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
    reset()
  })

  it('defaults to exactly today\'s look', () => {
    const state = useViewOptionsStore.getState()
    expect(state.shading).toBe(true)
    expect(state.edges).toBe(true)
    expect(state.brightness).toBe(1)
    expect(state.zebra).toBe(false)
    expect(state.curvature).toBe(false)
    expect(state.orbit_around_cursor).toBe(true)
    expect(state.collisionDebug).toBe(false)
    expect(state.shaderProbe).toBe(false)
    expect(state.docBench).toBe(false)
  })

  it('projects a document view over the defaults', () => {
    useViewOptionsStore.getState().applyView(partDoc({ edges: false, zebra: true, brightness: 1.5 }))
    const state = useViewOptionsStore.getState()
    expect(state.edges).toBe(false)
    expect(state.zebra).toBe(true)
    expect(state.brightness).toBe(1.5)
    expect(state.shading).toBe(true)
  })

  it('normalises an illegal hand-edited pair while projecting', () => {
    useViewOptionsStore.getState().applyView(partDoc({ shading: false, edges: false }))
    const state = useViewOptionsStore.getState()
    expect(state.shading).toBe(false)
    expect(state.edges).toBe(true)
  })

  it('keeps two documents separate', () => {
    useViewOptionsStore.getState().applyView(partDoc({ shading: false }))
    expect(useViewOptionsStore.getState().shading).toBe(false)
    useViewOptionsStore.getState().applyView(partDoc({ zebra: true }))
    const state = useViewOptionsStore.getState()
    expect(state.shading).toBe(true)
    expect(state.zebra).toBe(true)
  })

  it('projects the assembly document through the same path', () => {
    const assembly: AssemblyDoc = { version: 10, kind: 'assembly', features: [], view: { edges: false } }
    useViewOptionsStore.getState().applyView(assembly)
    expect(useViewOptionsStore.getState().edges).toBe(false)
  })

  it('dispatches a row through the registered editor instead of persisting it', () => {
    const save = vi.spyOn(backendBundle.preferences, 'save').mockResolvedValue(undefined)
    const dispatch = vi.fn()
    setViewOptionDispatcher(dispatch)

    useViewOptionsStore.getState().setEdges(false)
    expect(dispatch).toHaveBeenCalledWith('edges', false)
    expect(save).not.toHaveBeenCalled()
    // With an editor registered the document's projection is the writer, so
    // the store is allowed to lag until the doc effect publishes it.
    expect(useViewOptionsStore.getState().edges).toBe(true)
  })

  it('undo restores the previous option through the reducer and projection', () => {
    let doc = partDoc()
    const before = structuredClone(doc)
    setViewOptionDispatcher((key, value) => {
      applyPortedMutation(doc, { type: 'set_view_option', key, value })
      useViewOptionsStore.getState().applyView(doc)
    })

    useViewOptionsStore.getState().setEdges(false)
    expect(doc.view).toEqual({ edges: false })
    expect(useViewOptionsStore.getState().edges).toBe(false)

    doc = before
    useViewOptionsStore.getState().applyView(doc)
    expect(useViewOptionsStore.getState().edges).toBe(true)
  })

  it('persists the orbit-around-cursor choice through the port', () => {
    const save = vi.spyOn(backendBundle.preferences, 'save').mockResolvedValue(undefined)
    useViewOptionsStore.getState().setOrbitAroundCursor(false)

    expect(useViewOptionsStore.getState().orbit_around_cursor).toBe(false)
    expect(save).toHaveBeenCalledTimes(1)
    const [next, key, value] = save.mock.calls[0]
    expect(key).toBe('view')
    expect((value as { orbit_around_cursor: boolean }).orbit_around_cursor).toBe(false)
    expect(next.view).toEqual({ orbit_around_cursor: false })
  })

  it('seeds only the orbit preference from the port when boot calls sync', () => {
    localStorage.setItem('oversolved.preferences', JSON.stringify({
      document_sort: 'alphabetical',
      view: { orbit_around_cursor: false, shading: false, edges: false, zebra: true },
    }))
    syncViewOptionsFromPreferences()
    const state = useViewOptionsStore.getState()
    expect(state.orbit_around_cursor).toBe(false)
    // The document fields in the old record are not a document view.
    expect(state.shading).toBe(true)
    expect(state.edges).toBe(true)
    expect(state.zebra).toBe(false)
  })

  it('projects a document into a port-shaped record without any document keys', () => {
    expect(toViewPreferences({ orbit_around_cursor: true })).toEqual({ orbit_around_cursor: true })
    expect(JSON.stringify(toViewPreferences({ orbit_around_cursor: false }))).not.toContain('shading')
  })

  it('never writes the collision debug flag to the preferences port', () => {
    const save = vi.spyOn(backendBundle.preferences, 'save').mockResolvedValue(undefined)
    useViewOptionsStore.getState().setCollisionDebug(true)

    expect(save).not.toHaveBeenCalled()
    expect(useViewOptionsStore.getState().collisionDebug).toBe(true)
    expect(JSON.stringify(backendBundle.preferences.read())).not.toContain('collision')
  })

  it('toggles the shader probe and the crossing bench without persisting them', () => {
    const save = vi.spyOn(backendBundle.preferences, 'save').mockResolvedValue(undefined)
    useViewOptionsStore.getState().setShaderProbe(true)
    useViewOptionsStore.getState().setDocBench(true)
    expect(useViewOptionsStore.getState().shaderProbe).toBe(true)
    expect(useViewOptionsStore.getState().docBench).toBe(true)
    expect(save).not.toHaveBeenCalled()
  })

  it('previews a brightness drag and commits it on release', () => {
    const dispatch = vi.fn()
    setViewOptionDispatcher(dispatch)
    useViewOptionsStore.getState().setBrightness(1.7)
    expect(useViewOptionsStore.getState().brightness).toBe(1.7)
    expect(dispatch).not.toHaveBeenCalled()

    useViewOptionsStore.getState().commitViewOption('brightness')
    expect(dispatch).toHaveBeenCalledWith('brightness', 1.7)
  })

  it('clamps brightness and resets to 1', () => {
    useViewOptionsStore.getState().setBrightness(9)
    expect(useViewOptionsStore.getState().brightness).toBe(4)
    useViewOptionsStore.getState().setBrightness(Number.NaN)
    expect(useViewOptionsStore.getState().brightness).toBe(1)
    useViewOptionsStore.getState().setBrightness(0.8)
    useViewOptionsStore.getState().resetBrightness()
    expect(useViewOptionsStore.getState().brightness).toBe(1)
  })

  it('refuses to leave both drawn layers off without an editor', () => {
    reset({ shading: true, edges: true })
    useViewOptionsStore.getState().setEdges(false)
    expect(useViewOptionsStore.getState().edges).toBe(false)
    useViewOptionsStore.getState().setShading(false)
    expect(useViewOptionsStore.getState().shading).toBe(false)
    expect(useViewOptionsStore.getState().edges).toBe(true)
  })

  it('keeps zebra and curvature exclusive, the one just turned on winning', () => {
    reset({ shading: true, zebra: false, curvature: false })
    useViewOptionsStore.getState().setZebra(true)
    expect(useViewOptionsStore.getState().zebra).toBe(true)
    useViewOptionsStore.getState().setCurvature(true)
    expect(useViewOptionsStore.getState().curvature).toBe(true)
    expect(useViewOptionsStore.getState().zebra).toBe(false)
    useViewOptionsStore.getState().setZebra(true)
    expect(useViewOptionsStore.getState().zebra).toBe(true)
    expect(useViewOptionsStore.getState().curvature).toBe(false)
  })

  it('cannot arm an analysis material while shading is off', () => {
    reset({ shading: false, edges: true })
    useViewOptionsStore.getState().setZebra(true)
    expect(useViewOptionsStore.getState().zebra).toBe(false)
    useViewOptionsStore.getState().setCurvature(true)
    expect(useViewOptionsStore.getState().curvature).toBe(false)
  })

  it('clamps the stripe count', () => {
    useViewOptionsStore.getState().setZebraStripes(1)
    expect(useViewOptionsStore.getState().zebra_stripes).toBe(2)
    useViewOptionsStore.getState().setZebraStripes(200)
    expect(useViewOptionsStore.getState().zebra_stripes).toBe(40)
    useViewOptionsStore.getState().setZebraStripes(Number.NaN)
    expect(useViewOptionsStore.getState().zebra_stripes).toBe(DEFAULT_DOCUMENT_VIEW.zebra_stripes)
  })

  it('refuses an inverted or non-finite curvature range instead of storing it', () => {
    reset({ curvature_range: [0, 1] })
    useViewOptionsStore.getState().setCurvatureRange([2, 1])
    expect(useViewOptionsStore.getState().curvature_range).toEqual([0, 1])
    useViewOptionsStore.getState().setCurvatureRange([0, Number.NaN])
    expect(useViewOptionsStore.getState().curvature_range).toEqual([0, 1])
    useViewOptionsStore.getState().setCurvatureRange(null)
    expect(useViewOptionsStore.getState().curvature_range).toBeNull()
  })
})
