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

  it('keeps the stale chip look, which belongs to the reference chip', () => {
    expect(STYLES).toMatch(/\.mate-ref-chip\.stale\s*\{/)
  })
})
