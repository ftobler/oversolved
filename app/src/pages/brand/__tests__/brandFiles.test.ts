// The brand gallery rewrites the design tool export so it runs in a srcdoc
// frame without reaching outside the app: these pin each rewrite.
import { describe, it, expect } from 'vitest'
import { brandDocument, previewSize, studyHtml } from '../brandFiles'

const BASE = '/@fs/repo/design/brand/Brand.dc.html'

describe('brandFiles', () => {
  it('swaps the Google Fonts link for the self-hosted faces', () => {
    expect(studyHtml).toContain('fonts.googleapis.com')
    const doc = brandDocument(studyHtml, BASE)
    expect(doc).not.toMatch(/https?:\/\//)
    // Montserrat 800 and Space Grotesk 500 and 700. The hrefs are dev-server
    // URLs whose form depends on the resolver, so only their count is pinned.
    expect(doc.match(/<link rel="stylesheet"/g)).toHaveLength(3)
  })

  it('loads the runtime from the study folder, base first', () => {
    const doc = brandDocument(studyHtml, BASE)
    expect(doc).toContain('src="/@fs/repo/design/brand/support.js"')
    expect(doc).toContain('src="/@fs/repo/design/brand/vendor/react.js"')
    expect(doc.indexOf(`<base href="${BASE}">`)).toBeLessThan(doc.indexOf('<script src='))
  })

  it('reads the preview frame size from the page props', () => {
    expect(previewSize(studyHtml)).toEqual({ width: 1280, height: 1400 })
    expect(previewSize('<html></html>')).toEqual({ width: 1280, height: 1400 })
  })
})
