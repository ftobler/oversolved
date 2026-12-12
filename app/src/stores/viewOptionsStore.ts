// The viewport's viewer options: how the scene is drawn, as the open document
// says it should be.
//
// The document's `view` block is the source of truth (`utils/viewOptions.ts`
// holds the pure projection and the rules). This store publishes that
// projection for the viewport components to subscribe to, and its setters
// dispatch the `set_view_option` mutation through the open editor, so a view
// change is undoable and saved like any other edit. Only `orbit_around_cursor`
// stays a browser preference: it is how the mouse behaves, not how the document
// looks, and it is persisted through the preferences port.
//
// The transient debug flags (the ID-buffer overlay, the shader probe, the
// document crossing bench) and the scene's auto curvature range are not
// document state either; they live here in memory like they always did.
//
// Seeding the one browser preference happens once at boot (`main.tsx` calls
// `syncViewOptionsFromPreferences` before the first render), not as an import
// side effect: an import-time localStorage read makes every test that stubs the
// backend bundle for an unrelated page pay for a port it did not ask about. The
// document projection is published by the editor page that owns the open
// document (`hooks/useViewOptionsDocument.ts`).
import { create } from 'zustand'
import { backendBundle } from '@/adapters/backend'
import {
  DEFAULT_DOCUMENT_VIEW,
  MAX_ZEBRA_STRIPES,
  MIN_ZEBRA_STRIPES,
  normalizeViewOption,
  snapBrightness,
  viewOf,
  type CurvatureKind,
  type DocumentView,
  type ViewDocument,
  type ViewOptionKey,
  type ViewOptionValue,
} from '@/utils/viewOptions'
import { DEFAULT_VIEW_PREFERENCES } from '@/adapters/preferences'

/** One view-option change, as the editor's mutation path receives it. */
export type ViewOptionDispatcher = (key: ViewOptionKey, value: ViewOptionValue) => void

let dispatcher: ViewOptionDispatcher | null = null

/** Register the open editor's dispatch. The page owns the lifetime; a null
 *  registration returns the setters to a local preview for tests and for a
 *  viewport with no document behind it. */
export function setViewOptionDispatcher(next: ViewOptionDispatcher | null): void {
  dispatcher = next
}

function dispatch(key: ViewOptionKey, value: ViewOptionValue): boolean {
  if (dispatcher === null) return false
  dispatcher(key, value)
  return true
}

export interface ViewOptionsState extends DocumentView {
  // The ID-buffer debug renderpass. Deliberately NOT persisted: a debug overlay
  // returning after a reload would look like a rendering fault.
  collisionDebug: boolean
  // The per-frame shader compile probe. Same kind of viewer debug as the ID
  // buffer: a console logger coming back on every reload would be noise.
  shaderProbe: boolean
  // The phase-0 document crossing bench. One-shot and console-only, the same
  // transient debug shape as the probes above.
  docBench: boolean
  // The auto range the live scene produced, published by the viewport that
  // computed it so the dropdown's legend can name the numbers the bodies are
  // actually painted with. Transient, never persisted.
  curvatureAutoRange: [number, number] | null
  // How a right-drag orbits. A browser preference, never a document value.
  orbit_around_cursor: boolean

  // Publish the open document's `view` block over the defaults.
  applyView: (doc: ViewDocument) => void
  setShading: (on: boolean) => void
  setEdges: (on: boolean) => void
  setBrightness: (value: number) => void
  resetBrightness: () => void
  setZebra: (on: boolean) => void
  setZebraStripes: (value: number) => void
  setCurvature: (on: boolean) => void
  setCurvatureKind: (kind: CurvatureKind) => void
  setCurvatureRange: (range: [number, number] | null) => void
  setCurvatureAutoRange: (range: [number, number] | null) => void
  setAmbientOcclusion: (on: boolean) => void
  setCollisionDebug: (on: boolean) => void
  setShaderProbe: (on: boolean) => void
  setDocBench: (on: boolean) => void
  setOrbitAroundCursor: (on: boolean) => void
  // Commit a slider's live preview as one mutation on release.
  commitViewOption: (key: ViewOptionKey) => void
}

/** The persisted half of the state, as the port stores it. */
export function toViewPreferences(state: { orbit_around_cursor: boolean }): {
  orbit_around_cursor: boolean
} {
  return { orbit_around_cursor: state.orbit_around_cursor }
}

function persist(state: { orbit_around_cursor: boolean }): void {
  const next = {
    ...backendBundle.preferences.read(),
    view: toViewPreferences(state),
  }
  // Best-effort, like the sort preference: the value already changed in memory
  // and this session keeps it. A rejected write must not become an unhandled
  // rejection either, hence the explicit catch.
  void backendBundle.preferences.save(next, 'view', next.view).catch(() => {})
}

function documentViewOf(state: DocumentView): DocumentView {
  return {
    shading: state.shading,
    edges: state.edges,
    brightness: state.brightness,
    zebra: state.zebra,
    zebra_stripes: state.zebra_stripes,
    curvature: state.curvature,
    curvature_kind: state.curvature_kind,
    curvature_range: state.curvature_range,
    ambient_occlusion: state.ambient_occlusion,
  }
}

export const useViewOptionsStore = create<ViewOptionsState>((set, get) => {
  // A row with a document behind it dispatches; without one it previews the
  // legal value locally. The preview path is what the standalone viewport and
  // the dropdown's own tests take.
  const option = (key: ViewOptionKey, value: ViewOptionValue): void => {
    if (dispatch(key, value)) return
    set(normalizeViewOption(documentViewOf(get()), key, value))
  }

  return {
    ...DEFAULT_DOCUMENT_VIEW,
    orbit_around_cursor: DEFAULT_VIEW_PREFERENCES.orbit_around_cursor,
    collisionDebug: false,
    shaderProbe: false,
    docBench: false,
    curvatureAutoRange: null,

    applyView: (doc) => {
      set(viewOf(doc))
    },

    setShading: (on) => option('shading', on),
    setEdges: (on) => option('edges', on),

    // The slider previews while it is dragged; `commitViewOption` records the
    // release as one entry rather than one per pixel.
    setBrightness: (value) => {
      set({ brightness: Number.isFinite(value) ? snapBrightness(value) : DEFAULT_DOCUMENT_VIEW.brightness })
    },

    resetBrightness: () => {
      set({ brightness: DEFAULT_DOCUMENT_VIEW.brightness })
      dispatch('brightness', DEFAULT_DOCUMENT_VIEW.brightness)
    },

    setZebra: (on) => option('zebra', on),
    setZebraStripes: (value) => {
      if (!Number.isFinite(value)) {
        set({ zebra_stripes: DEFAULT_DOCUMENT_VIEW.zebra_stripes })
        return
      }
      set({ zebra_stripes: Math.round(Math.min(MAX_ZEBRA_STRIPES, Math.max(MIN_ZEBRA_STRIPES, value))) })
    },

    setCurvature: (on) => option('curvature', on),
    setCurvatureKind: (kind) => option('curvature_kind', kind),
    setCurvatureRange: (range) => {
      // An inverted or non-finite range is not a user choice; keep the previous
      // one so the shader never divides by a negative span.
      if (range !== null && (!Number.isFinite(range[0]) || !Number.isFinite(range[1]) || range[0] >= range[1])) return
      option('curvature_range', range)
    },

    setCurvatureAutoRange: (range) => {
      // A derived value from the scene, so it is not a user edit and does not
      // touch the document or the preferences port.
      set({ curvatureAutoRange: range })
    },

    setOrbitAroundCursor: (on) => {
      set({ orbit_around_cursor: on })
      persist(get())
    },

    setAmbientOcclusion: (on) => option('ambient_occlusion', on),

    // The public exception to "options follow the layers": this flag exists
    // only to debug the ID buffer, so it is kept even while shading is off.
    setCollisionDebug: (on) => set({ collisionDebug: on }),

    // Same "options follow the layers" exception as collisionDebug: the probe
    // is a debug tool, so it stays armed regardless of what is drawn.
    setShaderProbe: (on) => set({ shaderProbe: on }),

    // The phase-0 bench is not a layer either: it runs the corpus once and
    // logs to the console, so it never touches the document.
    setDocBench: (on) => set({ docBench: on }),

    commitViewOption: (key) => {
      const value = documentViewOf(get())[key]
      if (!dispatch(key, value)) set(normalizeViewOption(documentViewOf(get()), key, value))
    },
  }
})

/** Re-seed the browser-only orbit preference from the port. Boot calls this
 *  once before the first render; tests and a future profile switch can call it
 *  again. */
export function syncViewOptionsFromPreferences(): void {
  useViewOptionsStore.setState({
    orbit_around_cursor: backendBundle.preferences.read().view.orbit_around_cursor,
  })
}
