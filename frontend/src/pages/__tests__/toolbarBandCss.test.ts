// The Lit Toolbar as the app draws it (design/ui-style-lit/components/Toolbar,
// user 2026-12-05): the app bar and the docked tool band are one square chrome
// header, every button in both rows is h-md, groups are parted by space-6 of
// empty space, and the active tool is the flat selection fill. jsdom applies no
// stylesheet, so the rules are read from the sheets; the bar heights the card
// column subtracts are pinned in narrowChrome.test.ts.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

const SRC = join(__dirname, '../..')
const HEADER_CSS = 'components/layout/AppHeader.css'
const PART_CSS = 'pages/Part.css'

// The declarations of the first top-level rule whose selector is exactly
// `selector`.
function rulePart(cssPath: string, selector: string): string {
  const css = readFileSync(join(SRC, cssPath), 'utf8')
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))
  expect(match, `${selector} rule in ${cssPath}`).not.toBeNull()
  return match![1]
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(entry => {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) return entry === '__tests__' ? [] : sourceFiles(path)
    return /\.(css|tsx?)$/.test(entry) ? [path] : []
  })
}

describe('docked tool band', () => {
  it('draws the app bar and the band as one chrome header with no line between', () => {
    for (const [sheet, selector] of [[HEADER_CSS, '.app-header'], [PART_CSS, '.editor-toolbar']]) {
      const rule = rulePart(sheet, selector)
      expect(rule).toMatch(/background:\s*var\(--chrome\);/)
      expect(rule).not.toMatch(/border/)
    }
  })

  it('sizes every header-row button at h-md', () => {
    for (const [sheet, selector] of [[HEADER_CSS, '.toolbar-btn'], [PART_CSS, '.editor-btn'], [PART_CSS, '.mode-btn']]) {
      const rule = rulePart(sheet, selector)
      expect(rule).toMatch(/width:\s*var\(--h-md\);/)
      expect(rule).toMatch(/height:\s*var\(--h-md\);/)
      expect(rule).toMatch(/border-radius:\s*var\(--radius-control\);/)
    }
    expect(rulePart(PART_CSS, '.mode-selector')).toMatch(/height:\s*var\(--h-md\);/)
  })

  it('slides a neutral lit thumb under the mode switch, pink only for an open edit', () => {
    const thumb = rulePart(PART_CSS, '.mode-thumb')
    expect(thumb).toMatch(/background:\s*linear-gradient\(var\(--control-top\), var\(--control-bottom\)\);/)
    expect(thumb).toMatch(/box-shadow:\s*var\(--shadow-lit\);/)
    expect(thumb).not.toMatch(/--mutation/)
    expect(thumb).toMatch(/transition:\s*transform/)
    expect(rulePart(PART_CSS, ".mode-selector[data-mutation='true'] .mode-thumb"))
      .toMatch(/background:\s*var\(--mutation\);/)
    expect(rulePart(PART_CSS, ".mode-selector[data-mutation='true'] .mode-thumb"))
      .toMatch(/box-shadow:\s*var\(--shadow-lit-color\);/)
    expect(rulePart(PART_CSS, '.mode-btn.active .icon')).toMatch(/color:\s*var\(--text\);/)
    expect(rulePart(PART_CSS, ".mode-selector[data-mutation='true'] .mode-btn.active .icon"))
      .toMatch(/color:\s*var\(--on-mutation\);/)
    expect(rulePart(PART_CSS, ".mode-selector[data-mode='feature'] .mode-thumb")).toMatch(/translateX\(var\(--h-md\)\)/)
    expect(rulePart(PART_CSS, ".mode-selector[data-mode='sheet'] .mode-thumb")).toMatch(/translateX\(calc\(var\(--h-md\) \* 2\)\)/)
    expect(rulePart(PART_CSS, '.mode-btn')).not.toMatch(/#b83b88/)
  })

  it('marks the active tool and an on toggle with the flat selection fill', () => {
    for (const [sheet, selector] of [[HEADER_CSS, '.toolbar-btn.active'], [PART_CSS, '.editor-btn.active']]) {
      expect(rulePart(sheet, selector)).toMatch(/background:\s*var\(--select-bg\);/)
    }
  })

  it('greys a disabled button in either row', () => {
    for (const [sheet, selector] of [[HEADER_CSS, '.toolbar-btn:disabled'], [PART_CSS, '.editor-btn:disabled']]) {
      expect(rulePart(sheet, selector)).toMatch(/color:\s*var\(--text-disabled\);/)
    }
  })

  // The squiggle means the rollback bar and nothing else.
  it('parts groups with space-6 of empty space, never a drawn divider', () => {
    const gap = rulePart(HEADER_CSS, '.toolbar-group-gap')
    expect(gap).toMatch(/width:\s*var\(--space-6\);/)
    expect(gap).not.toMatch(/background/)
    const leftovers = sourceFiles(SRC)
      .filter(path => /toolbar-separator|app-header-separator|tiling-sine-fine/.test(readFileSync(path, 'utf8')))
      .map(path => path.slice(SRC.length + 1))
    expect(leftovers).toEqual([])
  })

  it('keeps the rename button whole while the document name ellipsises', () => {
    expect(rulePart(HEADER_CSS, '.breadcrumb-rename')).toMatch(/flex:\s*none;/)
    expect(rulePart(HEADER_CSS, '.breadcrumb')).toMatch(/min-width:\s*0;/)
    const crumbs = rulePart(HEADER_CSS, '.breadcrumb-crumb,\n.breadcrumb-current')
    expect(crumbs).toMatch(/overflow:\s*hidden;/)
    expect(crumbs).toMatch(/text-overflow:\s*ellipsis;/)
  })
})
