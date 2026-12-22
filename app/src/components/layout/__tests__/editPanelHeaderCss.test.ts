// jsdom applies no stylesheet, so the header row's alignment is pinned against
// the stylesheets themselves: the verdict pair and the neutral third button live
// in the shared Glass.css (a dialog must not depend on Part.css), the row itself
// travels with components/shared/CardHeader.tsx in CardHeader.css, and the part
// and assembly pages keep only the tree row's own icon buttons.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const PART_CSS = readFileSync(join(__dirname, '../../../pages/Part.css'), 'utf8')
const GLASS_CSS = readFileSync(join(__dirname, '../Glass.css'), 'utf8')
const CARD_HEADER_CSS = readFileSync(join(__dirname, '../CardHeader.css'), 'utf8')
const SECTION_CSS = readFileSync(join(__dirname, '../../Viewport/SectionPanel.css'), 'utf8')

describe('edit card header buttons', () => {
  it('keeps the tree row on the shared h-sm icon-button rule', () => {
    const buttons = /\.feature-edit-btn,[\s\S]*?\.part-context-btn\s*\{([^}]*)\}/.exec(PART_CSS)![0]
    expect(buttons).toMatch(/width:\s*var\(--h-sm\)/)
    expect(buttons).toMatch(/height:\s*var\(--h-sm\)/)
  })

  it('keeps the tree row on the shared icon size', () => {
    const icons = /\.feature-edit-btn \.icon,[\s\S]*?\.part-context-btn \.icon\s*\{([^}]*)\}/.exec(PART_CSS)![0]
    expect(icons).toMatch(/width:\s*var\(--icon-size\)/)
    expect(icons).toMatch(/height:\s*var\(--icon-size\)/)
  })

  it('puts Rename on the shared verdict row at the verdict size', () => {
    const verdicts = /\.feature-ok-btn,[\s\S]*?\.feature-neutral-btn\s*\{([^}]*)\}/.exec(GLASS_CSS)![0]
    expect(verdicts).toContain('.feature-rename-btn')
    expect(verdicts).toMatch(/width:\s*var\(--h-sm\)/)
    expect(verdicts).toMatch(/height:\s*var\(--h-sm\)/)
    expect(GLASS_CSS).toMatch(/\.feature-rename-btn \.icon,[\s\S]*?\{[^}]*width:\s*var\(--icon-size\)/)
  })

  it('reads Rename as a neutral action, not a third verdict', () => {
    expect(GLASS_CSS).toMatch(
      /\.feature-rename-btn,\s*\n\.feature-neutral-btn\s*\{[^}]*background:\s*none[^}]*color:\s*var\(--text-2\)/,
    )
    expect(GLASS_CSS).toMatch(
      /\.feature-rename-btn:hover,\s*\n\.feature-neutral-btn:hover\s*\{[^}]*background:\s*var\(--raised\)/,
    )
  })

  it('keeps the shared header row with the component, out of Part.css', () => {
    expect(CARD_HEADER_CSS).toMatch(/\.card-header-title\s*\{[^}]*text-overflow:\s*ellipsis/)
    for (const selector of ['.card-header', '.card-header-title']) {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      expect(new RegExp(`(?:^|\\n)${escaped}\\s*\\{`).test(PART_CSS), selector).toBe(false)
    }
  })

  it('keeps every disabled verdict at its size and colour', () => {
    const disabled = /\.feature-ok-btn:disabled,[\s\S]*?\.feature-neutral-btn:disabled\s*\{([^}]*)\}/.exec(GLASS_CSS)![0]
    expect(disabled).toContain('.feature-cancel-btn:disabled')
    expect(disabled).toContain('.feature-neutral-btn:disabled')
    expect(disabled).toMatch(/opacity:\s*0\.5/)
    expect(disabled).toMatch(/cursor:\s*not-allowed/)
  })

  it('lets the section card keep its neutral title and icon over the shared pink', () => {
    // The compound selectors are the whole point: they beat the shared header
    // rules, whatever order the sheets load in.
    expect(SECTION_CSS).toMatch(
      /\.card-header-title\.section-panel-title,\s*\n\.card-header:has\(> \.section-panel-title\) > \.feature-icon\s*\{[^}]*color:\s*var\(--text\)/,
    )
  })
})

// The head on the edit panel's grid (user, 2026-12-05): an h-sm row whose icon
// starts 12px in, centred in a space-2 band between the card's top edge and a
// full-width edge hairline, with the commit pair ending space-2 from the right.
describe('edit card header grid', () => {
  const header = /\.card-header\s*\{([^}]*)\}/.exec(CARD_HEADER_CSS)![1]

  it('is an h-sm row plus its space-2 bands and hairline (border-box), with the icon-to-title gap of space-2', () => {
    // A bare h-sm height would leave 12px of content and let the 28px buttons
    // overflow the band onto the card's top edge.
    expect(header).toMatch(/height:\s*calc\(var\(--h-sm\)\s*\+\s*2\s*\*\s*var\(--space-2\)\s*\+\s*1px\)/)
    expect(header).toMatch(/gap:\s*var\(--space-2\)/)
  })

  it('centres the head in a space-2 band with the content 12px in', () => {
    expect(header).toMatch(/padding:\s*var\(--space-2\) var\(--space-2\) var\(--space-2\) var\(--space-3\)/)
  })

  it('draws the dialog header hairline in the edge colour under the head', () => {
    expect(header).toMatch(/border-bottom:\s*1px solid var\(--edge\)/)
  })

  it('colours the title and its icon with the mutation text colour', () => {
    expect(CARD_HEADER_CSS).toMatch(
      // Bare, or inside the hover target of a card with a quick doc.
      /\.card-header > \.feature-icon,\s*\n\.card-header > \.quick-doc-anchor > \.feature-icon\s*\{[^}]*color:\s*var\(--mutation-text\)/,
    )
    expect(CARD_HEADER_CSS).toMatch(/\.card-header-title\s*\{[^}]*color:\s*var\(--mutation-text\)/)
  })

  it('joins the commit pair over the head gap to a 1px seam', () => {
    expect(CARD_HEADER_CSS).toMatch(
      /\.card-header > \.feature-ok-btn \+ \.feature-cancel-btn\s*\{[^}]*margin-left:\s*calc\(1px - var\(--space-2\)\)/,
    )
  })
})
