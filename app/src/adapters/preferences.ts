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

// ─── browser-only viewer preference ───
// `orbit_around_cursor` is how the mouse behaves on a right-drag, not how the
// document looks, so it stays a browser preference while every other viewer
// option lives in the document's `view` block (`utils/viewOptions.ts`). The
// stored `view` record is read once on upgrade for this one key; the document
// fields an older build kept there are ignored, never migrated into a document.
export type { CurvatureKind } from '@/utils/viewOptions'

export {
  MIN_BRIGHTNESS,
  MAX_BRIGHTNESS,
  BRIGHTNESS_STEP,
  MIN_ZEBRA_STRIPES,
  MAX_ZEBRA_STRIPES,
  brightnessToSlider,
  sliderToBrightness,
  snapBrightness,
} from '@/utils/viewOptions'

export interface ViewPreferences {
  // A right-drag turns about the body point under the cursor instead of the
  // camera target. On by default: it is how the user asked to reach a corner
  // the fixed pivot cannot.
  orbit_around_cursor: boolean
}

export const DEFAULT_VIEW_PREFERENCES: Readonly<ViewPreferences> = Object.freeze({
  orbit_around_cursor: true,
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

type RawView = { [field: string]: unknown }

/**
 * An upgrade reads only the browser preference from the stored `view` record.
 * The document fields an older build kept there (shading, edges, brightness
 * and the rest) are deliberately not copied into a document: a file that never
 * chose a view keeps the defaults, so two users opening the same file see the
 * same thing.
 */
function readView(raw: unknown): ViewPreferences {
  const record: RawView = raw !== null && typeof raw === 'object' ? raw as RawView : {}
  return {
    orbit_around_cursor: isBoolean(record.orbit_around_cursor)
      ? record.orbit_around_cursor
      : DEFAULT_VIEW_PREFERENCES.orbit_around_cursor,
  }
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
    // not worth an error toast over, let alone an unhandled rejection, so the
    // write is best-effort and the in-memory value stands for this session.
    try { localStorage.setItem(LS_KEY, JSON.stringify(next)) } catch {  /* quota / disabled */ }
  }
}
