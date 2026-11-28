// `mesh_rev` is the main thread's whole proof that a body's render mesh is the
// one it already holds (hooks/carryPartObjects.ts), so two tessellations must
// never share a token: not two calls, and not two module lifetimes, because the
// mesh cache dies with the Worker and its ids would otherwise restart at 1 in
// the respawned one.
import { describe, it, expect, vi } from 'vitest'

async function freshModule() {
  vi.resetModules()
  return import('../meshRev')
}

describe('nextMeshRev', () => {
  it('mints a distinct token for every call in one lifetime, under one nonce', async () => {
    const { nextMeshRev } = await freshModule()
    const first = nextMeshRev()
    const second = nextMeshRev()

    expect(first).not.toBe(second)
    expect(first.split(':')[0]).toBe(second.split(':')[0])
  })

  it('never repeats a token across a module respawn', async () => {
    const before = await freshModule()
    const beforeRev = before.nextMeshRev()

    const after = await freshModule()
    const afterRev = after.nextMeshRev()

    // Both call the first token of their lifetime, so this compares nonces.
    expect(afterRev).not.toBe(beforeRev)
  })
})
