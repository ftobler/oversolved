// The status line's alignment and the plane editor's missing divider are CSS
// only: jsdom applies no stylesheet, so the sheet that owns them is the source
// of truth here, as in featureListDensity.test.ts. The line has to say
// left-aligned itself because index.css centers text app-wide on `#root`, and
// it has to stretch because a flex parent would otherwise shrink the mark to a
// centred pill.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const PART_CSS = readFileSync(join(__dirname, '../Part.css'), 'utf8')
const GLASS_CSS = readFileSync(join(__dirname, '../../components/layout/Glass.css'), 'utf8')

// The declarations of the first rule whose selector is exactly `selector`.
function rulePart(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = PART_CSS.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))
  expect(match, `${selector} rule in pages/Part.css`).not.toBeNull()
  return match![1]
}

describe('editor status line', () => {
  it('starts at the left edge whatever the ancestor aligns', () => {
    const part = rulePart('.status-message')
    expect(part).toMatch(/text-align:\s*left/)
    expect(part).toMatch(/align-self:\s*stretch/)
  })

  it('carries the same level colours as the tree rows and the card icon', () => {
    // Icon and text always match (user, 2026-12-05): one token per level.
    for (const selector of ['.status-message--error', '.feature-name.feature-name-error', '.feature-status-icon--error']) {
      expect(rulePart(selector), selector).toMatch(/color:\s*var\(--error-text\)/)
    }
    for (const selector of ['.status-message--warning', '.feature-name.feature-name-warning', '.feature-status-icon--warning']) {
      expect(rulePart(selector), selector).toMatch(/color:\s*var\(--warn\)/)
    }
  })
})

describe('status card in the right column', () => {
  it('joins the column flow after the edit panel', () => {
    // In flow: a mark pushes the cards below it down, scrolls with the column
    // on a phone and cannot land over the HUD band.
    expect(rulePart('.right-overlay-stack')).toMatch(/gap:\s*var\(--right-stack-gap\)/)
    const part = rulePart('.feature-status-panel')
    expect(part).toMatch(/display:\s*flex/)
    expect(part).not.toMatch(/position:/)
  })

  it('docks space-1 under the edit panel instead of the column gap', () => {
    expect(rulePart('.feature-edit-panel + .feature-status-panel'))
      .toMatch(/margin-top:\s*calc\(var\(--space-1\) - var\(--right-stack-gap\)\)/)
  })

  it('sits on the panel grid: space-2 above and below, space-3 at the sides', () => {
    expect(rulePart('.feature-status-panel')).toMatch(/padding:\s*var\(--space-2\) var\(--space-3\)/)
  })

  it('tints the card by level over the frost', () => {
    expect(rulePart('.feature-status-panel.feature-status-panel--warning')).toMatch(/var\(--warn-bg\)/)
    expect(rulePart('.feature-status-panel.feature-status-panel--error')).toMatch(/var\(--error-bg\)/)
  })
})

describe('status card icon size', () => {
  it('sizes the header icons and the status mark from one shared token', () => {
    // The card's header lives in Glass.css, the mark's card in Part.css; neither
    // may restate the size or the wrap card would drift from the editor above.
    expect(GLASS_CSS).toMatch(/:root\s*\{[^}]*--icon-size:\s*20px/)
    expect(GLASS_CSS).toMatch(/\.feature-icon\s*\{[^}]*width:\s*var\(--icon-size\)/)
    expect(GLASS_CSS).toMatch(/\.feature-icon\s*\{[^}]*height:\s*var\(--icon-size\)/)
    expect(GLASS_CSS).toMatch(/\.feature-rename-btn \.icon,[\s\S]*?\{[^}]*width:\s*var\(--icon-size\)/)
    const icon = rulePart('.feature-status-icon')
    expect(icon).toMatch(/width:\s*var\(--icon-size\)/)
    expect(icon).toMatch(/height:\s*var\(--icon-size\)/)
    expect(icon).not.toMatch(/margin-top/)
  })

  it('centres the mark on the first line of a wrapped message', () => {
    expect(rulePart('.feature-status-panel')).toMatch(/gap:\s*var\(--space-2\)/)
    expect(rulePart('.feature-status-panel .status-message')).toMatch(/line-height:\s*var\(--icon-size\)/)
  })
})

describe('plane editor frame', () => {
  it('draws no divider above the fields', () => {
    expect(rulePart('.plane-editor')).not.toMatch(/border/)
  })

  it('adds no spacing of its own: the rows carry the rhythm', () => {
    // A row is its h-sm control plus 1px above and below, so rows step 30px
    // like the tree's; a gap or margin here would break that step.
    const part = rulePart('.plane-editor')
    expect(part).not.toMatch(/gap:|margin|padding/)
    const row = rulePart('.feature-field-row')
    expect(row).toMatch(/min-height:\s*var\(--h-sm\)/)
    expect(row).toMatch(/padding:\s*1px 0 1px var\(--space-1\)/)
  })
})
