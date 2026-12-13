import { describe, it, expect, beforeEach } from 'vitest'
import { clearNameCache, getName, seedName } from '../nameCache'

// The breadcrumb's synchronous name source: a plain map the seeding verbs keep
// in step. No revision machinery, so the whole contract is these three calls.
describe('workspace name cache', () => {
  beforeEach(clearNameCache)

  it('round-trips a seeded name', () => {
    seedName('ws1', 'Brackets')
    expect(getName('ws1')).toBe('Brackets')
  })

  it('has nothing for a workspace that was never seeded', () => {
    expect(getName('ghost')).toBeUndefined()
  })

  it('a later seed replaces the earlier name, as a rename expects', () => {
    seedName('ws1', 'Old')
    seedName('ws1', 'New')
    expect(getName('ws1')).toBe('New')
  })

  it('clear drops every entry', () => {
    seedName('ws1', 'One')
    seedName('ws2', 'Two')
    clearNameCache()
    expect(getName('ws1')).toBeUndefined()
    expect(getName('ws2')).toBeUndefined()
  })
})
