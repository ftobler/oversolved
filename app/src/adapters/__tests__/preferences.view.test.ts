// @vitest-environment jsdom
//
// The browser preference record keeps only `orbit_around_cursor` from the old
// viewer-options object. The document fields an older build stored there are
// deliberately ignored on upgrade: the document's own `view` block is the
// source of truth now, and a file that never chose a view keeps the defaults.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { DEFAULT_VIEW_PREFERENCES, readLocalPrefs } from '@/adapters/preferences'

const KEY = 'oversolved.preferences'

function store(prefs: unknown): void {
  localStorage.setItem(KEY, JSON.stringify(prefs))
}

describe('the browser view preference', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('fills the orbit default when the key is missing', () => {
    expect(readLocalPrefs().view).toEqual(DEFAULT_VIEW_PREFERENCES)
  })

  it('fills the orbit default when the record is malformed', () => {
    localStorage.setItem(KEY, '{not json')
    expect(readLocalPrefs().view).toEqual(DEFAULT_VIEW_PREFERENCES)
    localStorage.setItem(KEY, '5')
    expect(readLocalPrefs().view).toEqual(DEFAULT_VIEW_PREFERENCES)
  })

  it('fills the orbit default when the record predates the view object', () => {
    store({ document_sort: 'alphabetical' })
    const prefs = readLocalPrefs()
    expect(prefs.document_sort).toBe('alphabetical')
    expect(prefs.view).toEqual(DEFAULT_VIEW_PREFERENCES)
  })

  it('orbits around the cursor unless the record says otherwise', () => {
    expect(readLocalPrefs().view.orbit_around_cursor).toBe(true)
    store({ view: { orbit_around_cursor: false } })
    expect(readLocalPrefs().view.orbit_around_cursor).toBe(false)
    // A non-boolean is a stale or hand-edited value: fall back, do not coerce.
    store({ view: { orbit_around_cursor: 'yes' } })
    expect(readLocalPrefs().view.orbit_around_cursor).toBe(true)
  })

  it('ignores the document options an older record stored beside it', () => {
    store({
      view: {
        shading: false, edges: false, brightness: 1.5, zebra: true,
        zebra_stripes: 30, curvature: true, curvature_kind: 'gaussian',
        curvature_range: [1, 4], ambient_occlusion: true, orbit_around_cursor: false,
      },
    })
    const view = readLocalPrefs().view
    expect(view).toEqual({ orbit_around_cursor: false })
    expect(view).not.toHaveProperty('shading')
    expect(view).not.toHaveProperty('brightness')
    expect(view).not.toHaveProperty('zebra')
  })

  it('no longer puts ao_strength in the defaults', () => {
    expect(readLocalPrefs().view).not.toHaveProperty('ao_strength')
    expect(DEFAULT_VIEW_PREFERENCES).not.toHaveProperty('ao_strength')
  })
})
