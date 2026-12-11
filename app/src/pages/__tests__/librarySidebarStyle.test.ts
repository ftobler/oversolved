// The Library rail's fills and header are CSS only: jsdom applies no
// stylesheet, so the sheet is the source of truth. The active row must sit
// halfway between the hover fill and black (user, 2026-11-29), there is no
// rule above the LIBRARY label, and the label starts at the row boxes' left
// edge.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const DOCUMENTS_CSS = readFileSync(join(__dirname, '../Documents.css'), 'utf8')

// The declarations of the rule whose selector is exactly `selector`.
function rulePart(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = DOCUMENTS_CSS.match(
    new RegExp(`(?:^|\\n)[ \\t]*${escaped}[ \\t]*\\{([^}]*)\\}`),
  )
  expect(match, `${selector} rule in pages/Documents.css`).not.toBeNull()
  return match![1]
}

// The fills live on the page layout, so the tile actions can share them.
function token(name: string): string {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(rulePart('.documents-layout'))
  expect(match, `${name} on .documents-layout`).not.toBeNull()
  return match![1].trim()
}

// The colour channels of a six-digit hex, so a midpoint can be computed.
function rgb(hex: string): number[] {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  expect(match, `${hex} is a six-digit hex colour`).not.toBeNull()
  return match!.slice(1).map(part => Number.parseInt(part, 16))
}

// The effective left margin, whether declared alone or in the shorthand.
function marginLeft(declarations: string): string {
  const explicit = /margin-left:\s*([^;]+);/.exec(declarations)
  if (explicit) return explicit[1].trim()
  const shorthand = /(?:^|[\s;])margin:\s*([^;]+);/.exec(declarations)
  expect(shorthand, 'a margin or margin-left declaration').not.toBeNull()
  const parts = shorthand![1].trim().split(/\s+/)
  const left = parts.length === 1 ? parts[0]
    : parts.length === 2 ? parts[1]
      : parts.length === 3 ? parts[1]
        : parts[3]
  return left
}

describe('library sidebar style', () => {
  it('sits the active fill halfway between the hover fill and black', () => {
    const hover = rgb(token('--sidebar-hover'))
    const active = rgb(token('--sidebar-active'))
    expect(active).toEqual(hover.map(channel => Math.round(channel / 2)))
  })

  it('paints the rows from the tokens, not from literals', () => {
    expect(rulePart('.sidebar-item:hover')).toMatch(/background-color:\s*var\(--sidebar-hover\)/)
    const active = rulePart('.sidebar-item.active')
    expect(active).toMatch(/background:\s*var\(--sidebar-active\)/)
    expect(active).toMatch(/color:\s*#fff/)
    expect(token('--sidebar-active')).not.toBe('#000')
    expect(token('--sidebar-active')).not.toBe(token('--sidebar-hover'))
  })

  it('keeps the active fill while the active row is hovered', () => {
    expect(rulePart('.sidebar-item.active:hover')).toMatch(
      /background:\s*var\(--sidebar-active\)/,
    )
  })

  it('hovers the tile action buttons as Lit ghost icon buttons', () => {
    // The row-button lighten token on a rounded square: `raised` is nearly the
    // tile's own fill and does not show.
    const hover = rulePart('.btn-tile-action:hover,\n.btn-delete-tile:hover')
    expect(hover).toMatch(/background:\s*var\(--hover-tint\)/)
    expect(hover).not.toMatch(/rgba/)
  })

  it('drops the rule above the LIBRARY label', () => {
    const section = rulePart('.sidebar-section')
    expect(section).not.toMatch(/(?:^|[\s;])border(?:-top)?\s*:/)
    expect(section).not.toMatch(/(?:^|[\s;])padding(?:-top)?\s*:/)
  })

  it('aligns the LIBRARY label with the row boxes', () => {
    expect(marginLeft(rulePart('.sidebar-section'))).toBe('0')
  })
})
