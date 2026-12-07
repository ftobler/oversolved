// One red for an unsolved mate: the row's name takes the shared
// feature-name-error modifier, so the assembly sheet must not keep a
// mate-row-only colour beside it. jsdom applies no stylesheet, so the rule is
// pinned against the sheet itself.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ASSEMBLY_CSS = readFileSync(join(__dirname, '../../../pages/Assembly.css'), 'utf8')
const STYLES = ASSEMBLY_CSS.replace(/\/\*[\s\S]*?\*\//g, '')

describe('assembly mate row status CSS', () => {
  it('has no colour of its own on the mate row name', () => {
    expect(STYLES).not.toMatch(/\.mate-item[^{}]*\.feature-name/)
  })

  it('leaves a stale reference to the shared pick-chip fault look', () => {
    // MateEditor marks the chip `unresolved` / `failed`, the part chip's own
    // fault classes, so the assembly sheet keeps no red of its own for it.
    expect(STYLES).not.toMatch(/\.mate-ref-chip\.stale/)
  })
})
