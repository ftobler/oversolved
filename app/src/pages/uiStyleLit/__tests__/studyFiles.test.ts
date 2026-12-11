// The gallery reads the study from disk, so these pin that it finds every
// component, reads each card header, and wraps a preview with the study sheets
// without fetching anything from outside the app.
import { describe, it, expect } from 'vitest'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parseCardMeta, parseTokens, previewDocument, studyCards } from '../studyFiles'

const STUDY = join(__dirname, '..', '..', '..', '..', '..', 'design', 'ui-style-lit', 'components')

describe('studyFiles', () => {
  it('lists one card per component folder in the study', () => {
    const folders = readdirSync(STUDY, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    expect(studyCards().map((c) => c.name).sort()).toEqual(folders.sort())
  })

  it('reads the design tool card header', () => {
    expect(parseCardMeta('<!-- @dsCard group="Controls" height=200 width=900 subtitle="Flat track" -->'))
      .toEqual({ group: 'Controls', height: 200, width: 900, subtitle: 'Flat track' })
    expect(parseCardMeta('<!-- @dsCard height=288 -->'))
      .toEqual({ group: 'Cover', height: 288, width: null, subtitle: '' })
  })

  it('links the sheets into the preview head and nothing remote', () => {
    const doc = previewDocument('<html><head><title>x</title></head><body>hi</body></html>')
    expect(doc.indexOf('<link')).toBeLessThan(doc.indexOf('<title>'))
    expect(doc).not.toMatch(/https?:\/\//)
  })

  it('reads each token with its note', () => {
    expect(parseTokens(':root { --a: #fff; /* white */\n  --b: 4px;\n}')).toEqual([
      { name: '--a', value: '#fff', note: 'white' },
      { name: '--b', value: '4px', note: '' },
    ])
  })
})
