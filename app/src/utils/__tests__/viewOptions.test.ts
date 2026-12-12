// The pure view projection: a document's `view` block over the defaults, with
// the cross-field rules applied. This is the "delete the Viewport" half: no
// React, no store, no DOM.
import { describe, it, expect } from 'vitest'
import {
  DEFAULT_DOCUMENT_VIEW,
  VIEW_OPTION_KEYS,
  normalizeDocumentView,
  viewBlockOf,
  viewOf,
  type DocumentView,
} from '@/utils/viewOptions'
import type { AssemblyDoc, PartDoc } from '@/types/cad'

function part(view?: PartDoc['view']): PartDoc {
  return { version: 10, kind: 'part', features: [], ...(view !== undefined && { view }) }
}

describe('viewOf', () => {
  it('returns the defaults for a document with no view block', () => {
    expect(viewOf(part())).toEqual(DEFAULT_DOCUMENT_VIEW)
    expect(viewOf(null)).toEqual(DEFAULT_DOCUMENT_VIEW)
    expect(viewOf(undefined)).toEqual(DEFAULT_DOCUMENT_VIEW)
  })

  it('fills a partial block from the defaults', () => {
    const view = viewOf(part({ edges: false, zebra_stripes: 20 }))
    expect(view.edges).toBe(false)
    expect(view.zebra_stripes).toBe(20)
    expect(view.shading).toBe(true)
    expect(view.brightness).toBe(1)
    expect(view.curvature_kind).toBe('mean')
  })

  it('applies the cross-field rules to a hand-edited block', () => {
    const view = viewOf(part({ shading: false, edges: false, zebra: true, curvature: true }))
    expect(view.edges).toBe(true)
    expect(view.zebra).toBe(false)
    expect(view.curvature).toBe(false)
    expect(view.ambient_occlusion).toBe(false)
  })

  it('clamps a stored brightness and a stripe count', () => {
    const view = viewOf(part({ brightness: 99, zebra_stripes: 200 }))
    expect(view.brightness).toBe(4)
    expect(view.zebra_stripes).toBe(40)
  })

  it('reads an assembly document the same way', () => {
    const assembly: AssemblyDoc = { version: 10, kind: 'assembly', features: [], view: { curvature: true } }
    expect(viewOf(assembly).curvature).toBe(true)
  })

  it('keeps two documents independent', () => {
    const a = viewOf(part({ shading: false }))
    const b = viewOf(part({ zebra: true }))
    expect(a.shading).toBe(false)
    expect(a.zebra).toBe(false)
    expect(b.shading).toBe(true)
    expect(b.zebra).toBe(true)
  })

  it('never makes the orbit preference a document key', () => {
    expect(VIEW_OPTION_KEYS).not.toContain('orbit_around_cursor')
    expect(Object.keys(viewBlockOf(DEFAULT_DOCUMENT_VIEW))).not.toContain('orbit_around_cursor')
  })
})

describe('viewBlockOf', () => {
  it('writes only the keys that differ from their default', () => {
    const view: DocumentView = { ...DEFAULT_DOCUMENT_VIEW, edges: false, zebra: true, brightness: 1.5 }
    expect(viewBlockOf(view)).toEqual({ edges: false, brightness: 1.5, zebra: true })
    expect(viewBlockOf({ ...DEFAULT_DOCUMENT_VIEW })).toEqual({})
  })

  it('round-trips through normalizeDocumentView', () => {
    const view: DocumentView = {
      ...DEFAULT_DOCUMENT_VIEW,
      brightness: 2.25,
      curvature: true,
      curvature_kind: 'gaussian',
      curvature_range: [0.1, 0.4],
    }
    expect(normalizeDocumentView(viewBlockOf(view))).toEqual(view)
  })
})
