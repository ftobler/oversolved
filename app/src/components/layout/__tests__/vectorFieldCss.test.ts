// jsdom applies no stylesheet, so the one-row triple's CSS is pinned against
// the sheet itself. Three boxes on one row needed the squeezed label column and
// unit slot, and that squeeze is what clipped the values; the classes left with
// the markup, and a rule coming back would mean the squeeze did too.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ASSEMBLY_CSS = readFileSync(join(__dirname, '../../../pages/Assembly.css'), 'utf8')
const STYLES = ASSEMBLY_CSS.replace(/\/\*[\s\S]*?\*\//g, '')

describe('assembly vector field CSS', () => {
  it('has no one-row triple rule left', () => {
    expect(STYLES).not.toMatch(/\.instance-triple\b/)
    expect(STYLES).not.toMatch(/\.instance-axis\b/)
  })

  it('has no mate offset row rule left', () => {
    expect(STYLES).not.toMatch(/\.mate-offset-row\b/)
  })
})
