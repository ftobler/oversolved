// @vitest-environment jsdom
// The user's round trip: a viewer option set in a part must survive the YAML
// export and import, with no browser preference involved. The document is the
// only carrier; a fresh workspace on another browser must open the file with
// the stored view.
import { describe, it, expect, beforeEach } from 'vitest'
import { stringify as stringifyYaml } from 'yaml'
import { CURRENT_DOC_VERSION, loadPartDocText } from '@/persistence/docSchema'
import { applyPortedMutation } from '@/session/partMutationBridge'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { DEFAULT_DOCUMENT_VIEW, viewOf } from '@/utils/viewOptions'
import type { PartDoc } from '@/types/cad'

function freshDoc(): PartDoc {
  return { version: CURRENT_DOC_VERSION, kind: 'part', features: [] }
}

describe('the document view block', () => {
  beforeEach(() => {
    localStorage.clear()
    useViewOptionsStore.setState({ ...DEFAULT_DOCUMENT_VIEW })
  })

  it('round-trips through the part YAML export and a load with fresh preferences', () => {
    const doc = freshDoc()
    applyPortedMutation(doc, { type: 'set_view_option', key: 'edges', value: false })
    applyPortedMutation(doc, { type: 'set_view_option', key: 'zebra', value: true })

    const text = stringifyYaml(doc)
    expect(text).toContain('view:')
    expect(text).toContain('edges: false')
    expect(text).toContain('zebra: true')

    const loaded = loadPartDocText(text)
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return

    // The prompt is a fresh workspace on a browser with no preference record:
    // the viewport options must still read the file's view.
    useViewOptionsStore.getState().applyView(loaded.doc)
    const state = useViewOptionsStore.getState()
    expect(state.edges).toBe(false)
    expect(state.zebra).toBe(true)
    expect(state.shading).toBe(true)
  })

  it('a new document stores no view key', () => {
    const loaded = loadPartDocText('')
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    expect('view' in loaded.doc).toBe(false)
    expect(viewOf(loaded.doc)).toEqual(DEFAULT_DOCUMENT_VIEW)
  })

  it('a view changed back to the defaults leaves no view key behind', () => {
    const doc = freshDoc()
    applyPortedMutation(doc, { type: 'set_view_option', key: 'edges', value: false })
    expect(doc.view).toEqual({ edges: false })
    applyPortedMutation(doc, { type: 'set_view_option', key: 'edges', value: true })
    expect('view' in doc).toBe(false)
  })
})
