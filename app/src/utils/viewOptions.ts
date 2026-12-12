// The viewport's viewer options, in the spelling a document stores.
//
// They are document state now: the open document's `view` block is the source,
// and `viewOf` is the pure projection the viewport reads (defaults filled in,
// cross-field rules applied). Only keys that differ from the default are ever
// written, so a document that never touched a viewer option carries no `view`
// block at all.
//
// This module holds the one TypeScript implementation of the rules: the Rust
// loader and the `set_view_option` reducer carry the same rules for the stored
// form, and `viewOptions.test.ts` pins the two behaviours together. A viewer
// option is not a browser preference except for `orbit_around_cursor`, which is
// how the mouse behaves rather than how the document looks; it lives in
// `adapters/preferences.ts`.

import type { CurvatureKind, ViewBlock } from '@/types/generated/part'

export type { CurvatureKind }

export const MIN_BRIGHTNESS = 0.25
export const MAX_BRIGHTNESS = 4
export const BRIGHTNESS_STEP = 0.05
export const MIN_ZEBRA_STRIPES = 2
export const MAX_ZEBRA_STRIPES = 40

/** The value every field holds when the document does not name it. */
export interface DocumentView {
  shading: boolean
  edges: boolean
  brightness: number
  zebra: boolean
  zebra_stripes: number
  curvature: boolean
  curvature_kind: CurvatureKind
  curvature_range: [number, number] | null
  ambient_occlusion: boolean
}

/** One viewer option's key, the union `set_view_option` accepts. */
export type ViewOptionKey = keyof DocumentView
export type ViewOptionValue = DocumentView[ViewOptionKey]

/** The part or assembly document a projection can read. */
export type ViewDocument = { view?: ViewBlock } | null | undefined

export const VIEW_OPTION_KEYS: readonly ViewOptionKey[] = [
  'shading',
  'edges',
  'brightness',
  'zebra',
  'zebra_stripes',
  'curvature',
  'curvature_kind',
  'curvature_range',
  'ambient_occlusion',
]

/** Today's look exactly: shading on, edges on, no analysis material, exposure 1. */
export const DEFAULT_DOCUMENT_VIEW: Readonly<DocumentView> = Object.freeze({
  shading: true,
  edges: true,
  brightness: 1,
  zebra: false,
  zebra_stripes: 12,
  curvature: false,
  curvature_kind: 'mean',
  curvature_range: null,
  ambient_occlusion: false,
})

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean'
}

function isCurvatureKind(value: unknown): value is CurvatureKind {
  return value === 'mean' || value === 'gaussian'
}

function isRange(value: unknown): value is [number, number] {
  if (!Array.isArray(value) || value.length !== 2) return false
  const [lo, hi] = value
  return typeof lo === 'number' && typeof hi === 'number'
    && Number.isFinite(lo) && Number.isFinite(hi) && lo < hi
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

export function snapBrightness(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_DOCUMENT_VIEW.brightness
  const clamped = Math.min(MAX_BRIGHTNESS, Math.max(MIN_BRIGHTNESS, value))
  const snapped = Math.round(clamped / BRIGHTNESS_STEP) * BRIGHTNESS_STEP
  const rounded = Math.round(snapped * 100) / 100
  return Math.min(MAX_BRIGHTNESS, Math.max(MIN_BRIGHTNESS, rounded))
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
  return snapBrightness(geometricMean * Math.pow(factor, clampedPos))
}

/**
 * The cross-field rules, applied to whatever a record claims. Both drawn layers
 * off would draw nothing, and both analysis materials cannot own the one body
 * material. `prefer` names the option the caller just set, because turning
 * `curvature` on while `zebra` is on must turn zebra off rather than the other
 * way round; a record with no caller (a loaded file) prefers zebra, the rule
 * the app has always applied.
 */
function legalize(view: DocumentView, prefer?: ViewOptionKey): DocumentView {
  const next = { ...view }
  if (!next.shading && !next.edges) next.edges = true
  if (!next.shading) {
    next.zebra = false
    next.curvature = false
    next.ambient_occlusion = false
  }
  if (next.zebra && next.curvature) {
    if (prefer === 'curvature') next.zebra = false
    else next.curvature = false
  }
  if (next.zebra || next.curvature) next.ambient_occlusion = false
  return next
}

/**
 * A stored block (or any untrusted value) as the live view: every field is
 * checked on its own, so one stale value cannot reset the rest, and the
 * cross-field rules are reapplied.
 */
export function normalizeDocumentView(raw: unknown, prefer?: ViewOptionKey): DocumentView {
  const record: { [field: string]: unknown } =
    raw !== null && typeof raw === 'object' ? raw as { [field: string]: unknown } : {}
  const d = DEFAULT_DOCUMENT_VIEW
  return legalize({
    shading: isBoolean(record.shading) ? record.shading : d.shading,
    edges: isBoolean(record.edges) ? record.edges : d.edges,
    brightness: snapBrightness(clampNumber(record.brightness, MIN_BRIGHTNESS, MAX_BRIGHTNESS, d.brightness)),
    zebra: isBoolean(record.zebra) ? record.zebra : d.zebra,
    zebra_stripes: Math.round(clampNumber(record.zebra_stripes, MIN_ZEBRA_STRIPES, MAX_ZEBRA_STRIPES, d.zebra_stripes)),
    curvature: isBoolean(record.curvature) ? record.curvature : d.curvature,
    curvature_kind: isCurvatureKind(record.curvature_kind) ? record.curvature_kind : d.curvature_kind,
    curvature_range: isRange(record.curvature_range) ? [record.curvature_range[0], record.curvature_range[1]] : null,
    ambient_occlusion: isBoolean(record.ambient_occlusion) ? record.ambient_occlusion : d.ambient_occlusion,
  }, prefer)
}

/** The open document's view: the stored block over the defaults. */
export function viewOf(doc: ViewDocument): DocumentView {
  return normalizeDocumentView(doc?.view)
}

export function isViewOptionKey(key: string): key is ViewOptionKey {
  return (VIEW_OPTION_KEYS as readonly string[]).includes(key)
}

/** The stored spelling: only a key that differs from its default is written. */
export function viewBlockOf(view: DocumentView): ViewBlock {
  const block: ViewBlock = {}
  if (!view.shading) block.shading = false
  if (!view.edges) block.edges = false
  if (view.brightness !== DEFAULT_DOCUMENT_VIEW.brightness) block.brightness = view.brightness
  if (view.zebra) block.zebra = true
  if (view.zebra_stripes !== DEFAULT_DOCUMENT_VIEW.zebra_stripes) block.zebra_stripes = view.zebra_stripes
  if (view.curvature) block.curvature = true
  if (view.curvature_kind !== DEFAULT_DOCUMENT_VIEW.curvature_kind) block.curvature_kind = view.curvature_kind
  if (view.curvature_range !== null) block.curvature_range = view.curvature_range
  if (view.ambient_occlusion) block.ambient_occlusion = true
  return block
}

/**
 * One option applied to the current view, with the same value rules as the
 * reducer: a value that is not what its key accepts leaves the option alone.
 * Used by the store when no editor is registered (a standalone viewport or a
 * unit test), never by the document path itself.
 */
export function normalizeViewOption(
  view: DocumentView,
  key: ViewOptionKey,
  value: unknown,
): DocumentView {
  const next = { ...view }
  switch (key) {
    case 'shading':
      if (!isBoolean(value)) return view
      next.shading = value
      break
    case 'edges':
      if (!isBoolean(value)) return view
      next.edges = value
      break
    case 'zebra':
      if (!isBoolean(value)) return view
      next.zebra = value
      break
    case 'curvature':
      if (!isBoolean(value)) return view
      next.curvature = value
      break
    case 'ambient_occlusion':
      if (!isBoolean(value)) return view
      next.ambient_occlusion = value
      break
    case 'brightness':
      if (typeof value !== 'number' || !Number.isFinite(value)) return view
      next.brightness = snapBrightness(value)
      break
    case 'zebra_stripes':
      if (typeof value !== 'number' || !Number.isFinite(value)) return view
      next.zebra_stripes = Math.round(
        Math.min(MAX_ZEBRA_STRIPES, Math.max(MIN_ZEBRA_STRIPES, value)),
      )
      break
    case 'curvature_kind':
      if (!isCurvatureKind(value)) return view
      next.curvature_kind = value
      break
    case 'curvature_range':
      if (value !== null && !isRange(value)) return view
      next.curvature_range = value === null ? null : [value[0], value[1]]
      break
  }
  return legalize(next, key)
}
