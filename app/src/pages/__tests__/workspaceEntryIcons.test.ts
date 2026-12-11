// The workspace's entry actions are icon-font glyphs, which take the row's
// grey and hover white from the button colour. The generated icon SVGs are
// black strokes that only the app header and editor toolbars tint (an
// `invert` rule); here an <img> of one rendered black on the dark card, which
// is how the "New drawing" button broke. So the header keeps to glyphs.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const VIEW = readFileSync(join(__dirname, '..', 'WorkspaceView.tsx'), 'utf8')

describe('workspace entry actions', () => {
  it('draws the new-drawing button with a glyph like its neighbours', () => {
    const button = /aria-label="New drawing"[\s\S]*?<\/button>/.exec(VIEW)
    expect(button).not.toBeNull()
    expect(button![0]).toMatch(/<span className="material-icons">image<\/span>/)
  })

  it('has no untinted <img> icon', () => {
    expect(VIEW).not.toMatch(/<img\b/)
  })
})
