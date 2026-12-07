// The assembly navigator and its editor now float over the model like the part
// editor's cards, so the colours that were opaque for the old sidebar must be
// alpha twins now, and the sidebar's own chrome must be gone. CSS only: jsdom
// applies no stylesheet, so the sheets are the source of truth.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(__dirname, '../..')
const PART_CSS = readFileSync(join(SRC, 'pages/Part.css'), 'utf8')
const ASSEMBLY_CSS = readFileSync(join(SRC, 'pages/Assembly.css'), 'utf8')

// The declarations of the first rule whose selector is exactly `selector`.
function rulePart(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))
  expect(match, `${selector} rule`).not.toBeNull()
  return match![1]
}

describe('assembly glass twins', () => {
  it('takes every row state from the shared alpha tokens, with no assembly twin', () => {
    // The token sheet's row fills are already alpha over the frost, so the
    // assembly's old alpha twins of opaque part editor tints are gone.
    expect(rulePart(PART_CSS, '.feature-item.related,\n.part-item.related')).toMatch(/background:\s*var\(--related-bg\)/)
    expect(rulePart(PART_CSS, '.feature-item.selected,\n.part-item.selected')).toMatch(/background:\s*var\(--select-bg\)/)
    expect(ASSEMBLY_CSS).not.toMatch(/\.feature-item\.(?:related|selected)/)
  })

  it('keeps the verdict row tints at alpha over the frosted Parts card', () => {
    expect(rulePart(ASSEMBLY_CSS, '.assembly-verdict-error')).toMatch(/background:\s*rgba\(42, 20, 20, 0\.55\)/)
    expect(rulePart(ASSEMBLY_CSS, '.assembly-verdict-warning')).toMatch(/background:\s*rgba\(42, 36, 16, 0\.55\)/)
  })

  it('drops the row divider from the editor bodies now the card header separates them', () => {
    const part = /\.mate-editor,\s*\.instance-editor\s*\{([^}]*)\}/.exec(ASSEMBLY_CSS)![1]
    expect(part).not.toMatch(/border-top|margin-top|padding-top/)
  })

  it('draws the mate angle step button as the neutral well of the field it steps', () => {
    const part = /\.mate-angle-buttons button\s*\{([^}]*)\}/.exec(ASSEMBLY_CSS)![1]
    expect(part).toContain('var(--well)')
    expect(part).not.toMatch(/border:\s*1px/)
  })

  it('lets the editor rows carry the rhythm, with no gap between them', () => {
    const part = /\.mate-editor,\s*\.instance-editor\s*\{([^}]*)\}/.exec(ASSEMBLY_CSS)![1]
    expect(part).not.toMatch(/gap:/)
  })
})

describe('retired sidebar chrome', () => {
  it('has no opaque navigator column or splitter left in the shared sheet', () => {
    expect(PART_CSS).not.toMatch(/(?:^|\n)\.doc-sidebar\s*\{/)
    expect(PART_CSS).not.toMatch(/(?:^|\n)\.resize-handle\b/)
    // No phone rule may re-show a column that no longer exists.
    expect(PART_CSS).not.toMatch(/\.doc-container\.panels-open \.doc-sidebar\b/)
  })

  it('has no absolute assembly viewport host and no old tree wrapper', () => {
    expect(ASSEMBLY_CSS).not.toMatch(/(?:^|\n)\.assembly-viewport-host\b/)
    expect(ASSEMBLY_CSS).not.toMatch(/(?:^|\n)\.assembly-tree\b/)
  })
})
