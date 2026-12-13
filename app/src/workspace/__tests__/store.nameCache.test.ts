import { describe, it, expect, beforeEach } from 'vitest'
import { IdbWorkspaceStore } from '../store'
import { clearNameCache, getName } from '../nameCache'
import { resetWorkspaceIdb } from './idbHarness'

// The crumb paints from the name cache, so every store verb that mints or reads
// a name must leave it in step with what it just wrote: the name is in hand at
// each of them, and the route that follows reads it synchronously.
describe('IdbWorkspaceStore name cache seeding', () => {
  beforeEach(() => {
    resetWorkspaceIdb()
    clearNameCache()
  })

  it('create seeds the cache with the minted name', async () => {
    const store = new IdbWorkspaceStore()
    const { workspace } = await store.create('Bracket', { docKind: 'part' })
    expect(getName(workspace)).toBe('Bracket')
  })

  it('rename replaces the seeded name', async () => {
    const store = new IdbWorkspaceStore()
    const { workspace } = await store.create('Old', { docKind: 'part' })
    await store.rename(workspace, 'New')
    expect(getName(workspace)).toBe('New')
  })

  it('duplicate seeds the copy with its suggested name', async () => {
    const store = new IdbWorkspaceStore()
    const { workspace } = await store.create('Bracket', { docKind: 'part' })
    const { workspace: copy } = await store.duplicate(workspace)
    expect(getName(copy)).toBe('Bracket (copy)')
  })

  it('list seeds every summary it returns', async () => {
    const store = new IdbWorkspaceStore()
    await store.create('One', { docKind: 'part' })
    await store.create('Two', { docKind: 'part' })
    // Creating already seeds; start from a cold mirror so the listing is what
    // warms it, the way a visit to the library would.
    clearNameCache()

    const summaries = await store.list()

    expect(summaries.map(summary => summary.name).sort()).toEqual(['One', 'Two'])
    for (const summary of summaries) expect(getName(summary.workspace)).toBe(summary.name)
  })
})
