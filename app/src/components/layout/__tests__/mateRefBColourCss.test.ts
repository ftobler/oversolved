// The mate reference B chip takes its fill from the shared token sheet; the
// fault fills in PickChip.css still own a stale or failed chip, so the B rule
// excludes them and the shell keeps the one shared focus ring.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const GLASS_CSS = readFileSync(join(__dirname, '../Glass.css'), 'utf8')
const TOKENS_CSS = readFileSync(join(__dirname, '../../shared/tokens.css'), 'utf8')

describe('mate reference B chip CSS', () => {
  it('fills the B chip from --mate-ref-b and leaves the fault fills to win', () => {
    const rule = /\.mate-ref-chip--b \.feature-pick-chip-item:not\(\.unresolved\):not\(\.failed\)\s*\{([^}]*)\}/.exec(GLASS_CSS)
    expect(rule).not.toBeNull()
    expect(rule![1]).toMatch(/background:\s*var\(--mate-ref-b\)/)
    expect(TOKENS_CSS).toMatch(/--mate-ref-b:\s*#[0-9a-f]{6};/i)
  })
})
