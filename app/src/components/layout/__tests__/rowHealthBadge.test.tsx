// A tree row's health is a dot on its icon, never a colour on its label (the
// Lit study's FeatureRow). The markup is pinned through RowIcon; the look is
// CSS only, and jsdom applies no stylesheet, so the sheets are the source of
// truth for it.
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RowIcon } from '@/components/layout/RowIcon'

const PART_CSS = readFileSync(join(__dirname, '../../../pages/Part.css'), 'utf8')
const SHEETS = ['pages/Part.css', 'pages/Assembly.css', 'pages/Drawing.css']
  .map(path => readFileSync(join(__dirname, '../../..', path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''))

// The declarations of the first rule whose selector list is exactly `selector`.
function rulePart(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = PART_CSS.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))
  expect(match, `${selector} rule in pages/Part.css`).not.toBeNull()
  return match![1]
}

describe('RowIcon', () => {
  it.each([['error', 'Error'], ['warning', 'Warning']] as const)('badges the %s level, named for assistive tech', (level, label) => {
    const { container } = render(<RowIcon level={level}><span className="feature-icon" /></RowIcon>)
    const badge = container.querySelector('.row-icon > .row-badge')!
    expect(badge.classList.contains(`row-badge--${level}`)).toBe(true)
    expect(badge.getAttribute('role')).toBe('img')
    expect(badge.getAttribute('aria-label')).toBe(label)
  })

  it('keeps the icon column and draws no badge for a healthy row', () => {
    const { container } = render(<RowIcon><span className="feature-icon" /></RowIcon>)
    expect(container.querySelector('.row-icon > .feature-icon')).not.toBeNull()
    expect(container.querySelector('.row-badge')).toBeNull()
  })
})

describe('row health badge CSS', () => {
  it('pins an 8px dot to the icon corner in the level colour', () => {
    expect(rulePart('.row-icon')).toMatch(/position:\s*relative/)
    const badge = rulePart('.row-badge')
    expect(badge).toMatch(/position:\s*absolute/)
    expect(badge).toMatch(/width:\s*8px/)
    expect(badge).toMatch(/height:\s*8px/)
    expect(badge).toMatch(/border-radius:\s*50%/)
    expect(badge).toMatch(/box-shadow:\s*0 0 0 2px var\(--surface\)/)
    expect(rulePart('.row-badge--error')).toMatch(/background:\s*var\(--error\)/)
    expect(rulePart('.row-badge--warning')).toMatch(/background:\s*var\(--warn\)/)
  })

  it('never colours a row label by status', () => {
    for (const sheet of SHEETS) {
      expect(sheet).not.toMatch(/feature-name-(error|warning)/)
      expect(sheet).not.toMatch(/\.failed \.feature-name/)
    }
  })

  it('fades the icon of a hidden or suppressed row, never the badge', () => {
    // A hidden sketch with a warning still shows it at full strength.
    // One selector per line in a list, so a comma inside :is() stays whole.
    const fades = [...SHEETS[0].matchAll(/(?:^|\n)([^{}]+)\{[^}]*opacity:\s*0\.4/g)].map(match => match[1])
    const faded = fades.flatMap(list => list.split(/,\s*\n/).map(part => part.trim()))
    expect(faded).toContain('.feature-item:is(.invisible, .rolled-back):not(.dragging) > .feature-item-title > .row-icon > .feature-icon')
    expect(faded).toContain('.feature-item-title:has(> .feature-name-suppressed) > .row-icon > .feature-icon')
    expect(faded.filter(selector => /\.row-(icon|badge)$/.test(selector))).toEqual([])
  })
})
