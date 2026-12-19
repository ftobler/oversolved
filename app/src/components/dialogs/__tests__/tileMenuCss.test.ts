// The Lit TileMenu as the app draws it (design/ui-style-lit/components/TileMenu,
// user 2026-12-05: context menus are tiles): a frosted surface at the menu
// radius holding 40px tiles four a row, the tile corner nesting exactly in the
// surface padding, and a hover label that opens after 300ms. jsdom applies no
// stylesheet, so the rules are read from the sheet and the geometry is summed
// from the tokens they name.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

const SRC = join(__dirname, '../../..')
const read = (path: string) => readFileSync(join(SRC, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const SHEET = read('components/dialogs/TileMenu.css')
const TOKENS = read('components/shared/tokens.css')

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = SHEET.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))
  expect(match, `${selector} rule in TileMenu.css`).not.toBeNull()
  return match![1]
}

function declaration(selector: string, property: string): string {
  const match = new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+);`).exec(rule(selector))
  expect(match, `${property} in ${selector}`).not.toBeNull()
  return match![1].trim()
}

function px(token: string): number {
  const match = new RegExp(`${token}:\\s*(\\d+)px;`).exec(TOKENS)
  expect(match, `${token} in tokens.css`).not.toBeNull()
  return Number(match![1])
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path)
    return /\.(tsx?|css)$/.test(name) ? [path] : []
  })
}

describe('tile menu CSS', () => {
  it('draws a frosted surface at the menu radius', () => {
    expect(declaration('.tile-menu', 'background')).toBe('var(--surface-frost)')
    expect(declaration('.tile-menu', 'backdrop-filter')).toBe('blur(var(--frost-blur))')
    expect(declaration('.tile-menu', 'box-shadow')).toBe('var(--shadow-float)')
    expect(declaration('.tile-menu', 'border-radius')).toBe('var(--radius-menu)')
  })

  it('nests the tile corner in the padding so the two radii meet exactly', () => {
    const padding = parseInt(declaration('.tile-menu', 'padding'), 10)
    expect(declaration('.tile-menu-tile', 'border-radius')).toBe('var(--radius-control-sm)')
    expect(px('--radius-control-sm') + padding).toBe(px('--radius-menu'))
  })

  it('lays 40px tiles 2px apart in the columns the component sets, icons at 20px', () => {
    expect(declaration('.tile-menu', 'grid-template-columns')).toBe('repeat(var(--tile-columns), 40px)')
    expect(declaration('.tile-menu', 'gap')).toBe('2px')
    expect(declaration('.tile-menu-tile', 'width')).toBe('40px')
    expect(declaration('.tile-menu-tile', 'height')).toBe('40px')
    expect(declaration('.tile-menu-empty', 'width')).toBe('40px')
    expect(declaration('.tile-menu-empty', 'height')).toBe('40px')
    expect(declaration('.tile-menu-tile .icon', 'width')).toBe('20px')
    expect(declaration('.tile-menu-tile .icon', 'height')).toBe('20px')
  })

  it('fills a hovered or keyboard-focused tile with raised, and greys a disabled one', () => {
    expect(declaration('.tile-menu-tile:not(:disabled):hover,\n.tile-menu-tile:not(:disabled):focus-visible', 'background'))
      .toBe('var(--raised)')
    expect(declaration('.tile-menu-tile:disabled', 'color')).toBe('var(--text-disabled)')
    expect(declaration('.tile-menu-tile--danger:not(:disabled)', 'color')).toBe('var(--error-text)')
  })

  it('floats a 24px label under the tile, opened after 300ms of hover and at once when warm or focused', () => {
    expect(declaration('.tile-menu-tip', 'position')).toBe('absolute')
    expect(declaration('.tile-menu-tip', 'top')).toBe('calc(100% + 6px)')
    expect(declaration('.tile-menu-tip', 'height')).toBe('24px')
    expect(declaration('.tile-menu-tip', 'font')).toBe('var(--text-small)')
    expect(declaration('.tile-menu-tip', 'pointer-events')).toBe('none')
    expect(declaration('.tile-menu-tip', 'visibility')).toBe('hidden')
    expect(declaration('.tile-menu-tile:hover .tile-menu-tip', 'transition')).toBe('visibility 0s linear 300ms')
    expect(declaration(
      '.tile-menu.is-warm .tile-menu-tile:hover .tile-menu-tip,\n.tile-menu-tile:focus-visible .tile-menu-tip',
      'transition',
    )).toBe('none')
  })

  it('leaves no trace of the old list menu in the app', () => {
    const stale = sources(SRC).filter(path => /right-click-menu|dialogs\/RightClickMenu/.test(readFileSync(path, 'utf8')))
    expect(stale).toEqual([])
  })
})
