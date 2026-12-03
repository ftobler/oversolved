// Preferences capability: where user preferences (e.g. document sort) live.
//
// localStorage, not IndexedDB: these are a handful of small scalars read during
// the first render of the documents grid, and localStorage is the only browser
// store that can answer that synchronously. Putting them in the document
// database would cost an async hop and a loading flicker on every page load to
// remember which way a sort arrow points.
//
// Still a port rather than direct localStorage calls at the call site: the hook
// asks `backendBundle.preferences`, so preferences can later move (into the
// document store, into a synced profile) without touching the hook.
//
// `read` is deliberately synchronous, which is a real constraint on any future
// implementation, not an accident of this one: an async read would put a loading
// state and a first-render flicker into every consumer. A store that cannot
// answer synchronously has to cache into memory at boot and serve from there.

export type DocumentSort = 'alphabetical' | 'date_newest_first' | 'date_oldest_first'
// The workspace browser's two orders. 'date' is today's modified-first view,
// 'custom' is the tile order the user drags into place.
export type WorkspaceSort = 'date' | 'custom'
// The standard a new drawing document is seeded with. ISO is the app default;
// the choice only decides the new document's projection angle, line widths and
// title block, never an existing drawing's.
export type DrawingStandard = 'iso' | 'ansi'

const DOCUMENT_SORTS: ReadonlySet<string> = new Set(['alphabetical', 'date_newest_first', 'date_oldest_first'])
const WORKSPACE_SORTS: ReadonlySet<string> = new Set(['date', 'custom'])
const DRAWING_STANDARDS: ReadonlySet<string> = new Set(['iso', 'ansi'])

// A persisted value is untrusted: a stale or corrupted localStorage entry can
// carry anything, and the read is the only place it can be caught before the
// grid's sort switch sees a non-member.
function isDocumentSort(value: unknown): value is DocumentSort {
  return typeof value === 'string' && DOCUMENT_SORTS.has(value)
}

function isWorkspaceSort(value: unknown): value is WorkspaceSort {
  return typeof value === 'string' && WORKSPACE_SORTS.has(value)
}

function isDrawingStandard(value: unknown): value is DrawingStandard {
  return typeof value === 'string' && DRAWING_STANDARDS.has(value)
}

// ─── viewer options ───
// The viewport's viewer options travel with the same key. They are checked one
// field at a time so a single stale value cannot reset the rest of the view.
export type CurvatureKind = 'mean' | 'gaussian'

export const MIN_BRIGHTNESS = 0.25
export const MAX_BRIGHTNESS = 4
export const BRIGHTNESS_STEP = 0.05
export const MIN_ZEBRA_STRIPES = 2
export const MAX_ZEBRA_STRIPES = 40

export interface ViewPreferences {
  shading: boolean
  edges: boolean
  // The renderer's toneMappingExposure: one global multiplier over every
  // tone-mapped material (bodies, edges, sketches), not over HTML chrome.
  brightness: number
  zebra: boolean
  // Whole stripe periods across the reflected view direction. Higher is finer.
  zebra_stripes: number
  curvature: boolean
  curvature_kind: CurvatureKind
  // null means "auto from the scene, with the outliers clamped".
  curvature_range: [number, number] | null
  // A right-drag turns about the body point under the cursor instead of the
  // camera target. On by default: it is how the user asked to reach a corner
  // the fixed pivot cannot.
  orbit_around_cursor: boolean
  // Screen-space ambient occlusion on the body material's indirect light. Its
  // strength is a fixed shader constant, not a preference.
  ambient_occlusion: boolean
}

export const DEFAULT_VIEW_PREFERENCES: Readonly<ViewPreferences> = Object.freeze({
  // Today's look, exactly: a solution upgrade must not change the image.
  shading: true,
  edges: true,
  brightness: 1,
  zebra: false,
  zebra_stripes: 12,
  curvature: false,
  curvature_kind: 'mean',
  curvature_range: null,
  orbit_around_cursor: true,
  ambient_occlusion: false,
})

export interface UserPreferences {
  document_sort: DocumentSort
  // Browser-local, like document_sort: a reordering preference is not document
  // data and carries no undo entry. Defaulting to date keeps today's look.
  workspace_sort: WorkspaceSort
  // The same two orders for the entries inside a workspace, one choice for
  // every workspace; the custom order itself is per workspace (entryOrder.ts).
  entry_sort: WorkspaceSort
  drawing_standard: DrawingStandard
  view: ViewPreferences
}

export const DEFAULT_PREFS: UserPreferences = {
  document_sort: 'date_newest_first',
  workspace_sort: 'date',
  entry_sort: 'date',
  drawing_standard: 'iso',
  view: { ...DEFAULT_VIEW_PREFERENCES },
}

export interface PreferencesAdapter {
  read(): UserPreferences
  // `next` is the full updated set; `key`/`value` is the single changed field,
  // for a store that can write one field without rewriting the rest. Async
  // because writing may be slow or may fail -- the caller applies the change
  // optimistically and reverts if this rejects.
  save(next: UserPreferences, key: keyof UserPreferences, value: unknown): Promise<void>
}

const LS_KEY = 'oversolved.preferences'

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean'
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

function isCurvatureKind(value: unknown): value is CurvatureKind {
  return value === 'mean' || value === 'gaussian'
}

export function brightnessToSlider(value: number): number {
  if (!Number.isFinite(value)) return 0
  const clamped = Math.min(MAX_BRIGHTNESS, Math.max(MIN_BRIGHTNESS, value))
  const geometricMean = Math.sqrt(MIN_BRIGHTNESS * MAX_BRIGHTNESS)
  const factor = Math.sqrt(MAX_BRIGHTNESS / MIN_BRIGHTNESS)
  return Math.log(clamped / geometricMean) / Math.log(factor)
}

export function sliderToBrightness(position: number): number {
  if (!Number.isFinite(position)) return 1
  const clampedPos = Math.min(1, Math.max(-1, position))
  const geometricMean = Math.sqrt(MIN_BRIGHTNESS * MAX_BRIGHTNESS)
  const factor = Math.sqrt(MAX_BRIGHTNESS / MIN_BRIGHTNESS)
  const raw = geometricMean * Math.pow(factor, clampedPos)
  const snapped = Math.round(raw / BRIGHTNESS_STEP) * BRIGHTNESS_STEP
  const clamped = Math.min(MAX_BRIGHTNESS, Math.max(MIN_BRIGHTNESS, snapped))
  return Number(clamped.toFixed(2))
}

export function snapBrightness(value: number): number {
  if (!Number.isFinite(value)) return 1
  const clamped = Math.min(MAX_BRIGHTNESS, Math.max(MIN_BRIGHTNESS, value))
  const snapped = Math.round(clamped / BRIGHTNESS_STEP) * BRIGHTNESS_STEP
  return Number(Math.min(MAX_BRIGHTNESS, Math.max(MIN_BRIGHTNESS, snapped)).toFixed(2))
}

function isRange(value: unknown): value is [number, number] {
  if (!Array.isArray(value) || value.length !== 2) return false
  const [lo, hi] = value
  return typeof lo === 'number' && typeof hi === 'number'
    && Number.isFinite(lo) && Number.isFinite(hi) && lo < hi
}

/**
 * The cross-field rules, applied to whatever the record claims. Both layers off
 * would draw nothing, and both analysis materials cannot own the one body
 * material, so a hand-edited record is normalized rather than trusted.
 */
function normalizeView(view: ViewPreferences): ViewPreferences {
  const { shading } = view
  let { edges, zebra, curvature, ambient_occlusion } = view
  if (!shading && !edges) edges = true
  if (!shading) { zebra = false; curvature = false; ambient_occlusion = false }
  if (zebra && curvature) curvature = false
  // AO does not compose with an analysis material that replaces the look.
  if (zebra || curvature) ambient_occlusion = false
  return { ...view, shading, edges, zebra, curvature, ambient_occlusion }
}

type RawView = { [field: string]: unknown }

function readView(raw: unknown): ViewPreferences {
  const record: RawView = raw !== null && typeof raw === 'object' ? raw as RawView : {}
  const d = DEFAULT_VIEW_PREFERENCES
  return normalizeView({
    shading: isBoolean(record.shading) ? record.shading : d.shading,
    edges: isBoolean(record.edges) ? record.edges : d.edges,
    brightness: snapBrightness(clampNumber(record.brightness, MIN_BRIGHTNESS, MAX_BRIGHTNESS, d.brightness)),
    zebra: isBoolean(record.zebra) ? record.zebra : d.zebra,
    zebra_stripes: Math.round(clampNumber(record.zebra_stripes, MIN_ZEBRA_STRIPES, MAX_ZEBRA_STRIPES, d.zebra_stripes)),
    curvature: isBoolean(record.curvature) ? record.curvature : d.curvature,
    curvature_kind: isCurvatureKind(record.curvature_kind) ? record.curvature_kind : d.curvature_kind,
    curvature_range: record.curvature_range === null || record.curvature_range === undefined
      ? null
      : isRange(record.curvature_range) ? [record.curvature_range[0], record.curvature_range[1]] : null,
    orbit_around_cursor: isBoolean(record.orbit_around_cursor) ? record.orbit_around_cursor : d.orbit_around_cursor,
    ambient_occlusion: isBoolean(record.ambient_occlusion) ? record.ambient_occlusion : d.ambient_occlusion,
    // An old record's ao_strength is simply not copied into the rebuilt view.
  })
}

/**
 * Validate and normalize a view record that did not necessarily come through
 * `readLocalPrefs` (a test, a future profile port). One bad field falls back to
 * its default without resetting the rest, and the cross-field rules are
 * reapplied.
 */
export function normalizeViewPreferences(raw: unknown): ViewPreferences {
  return readView(raw)
}

export function readLocalPrefs(): UserPreferences {
  try {
    const raw = localStorage.getItem(LS_KEY)
    if (!raw) return { ...DEFAULT_PREFS, view: { ...DEFAULT_VIEW_PREFERENCES } }
    const parsed = JSON.parse(raw) as Partial<UserPreferences>
    return {
      document_sort: isDocumentSort(parsed.document_sort) ? parsed.document_sort : DEFAULT_PREFS.document_sort,
      workspace_sort: isWorkspaceSort(parsed.workspace_sort) ? parsed.workspace_sort : DEFAULT_PREFS.workspace_sort,
      entry_sort: isWorkspaceSort(parsed.entry_sort) ? parsed.entry_sort : DEFAULT_PREFS.entry_sort,
      drawing_standard: isDrawingStandard(parsed.drawing_standard) ? parsed.drawing_standard : DEFAULT_PREFS.drawing_standard,
      view: readView(parsed.view),
    }
  } catch {
    return { ...DEFAULT_PREFS, view: { ...DEFAULT_VIEW_PREFERENCES } }
  }
}

export class LocalPreferences implements PreferencesAdapter {
  read(): UserPreferences { return readLocalPrefs() }
  async save(next: UserPreferences): Promise<void> {
    // A browser with site data disabled throws here. Losing a view preference is
    // not worth an error banner over, let alone an unhandled rejection, so the
    // write is best-effort and the in-memory value stands for this session.
    try { localStorage.setItem(LS_KEY, JSON.stringify(next)) } catch {  /* quota / disabled */ }
  }
}
