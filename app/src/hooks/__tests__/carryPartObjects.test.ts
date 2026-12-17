// The main thread's half of mesh identity: a body whose `mesh_rev` matches one
// it already renders is the same mesh object worker-side, so its previous body
// object is kept and Part3D's memos (geometry, face/edge/vertex registration,
// hint indexes) all hit. The tokens themselves are minted in kernel/meshRev.ts
// and ride the solve reply on every tessellated body.
import { describe, it, expect } from 'vitest'

import { carryPartObjects, meshSetChanged } from '@/hooks/carryPartObjects'

const part = (id: string, mesh_rev?: string) => ({ id, created_by: 'ex1', modified_by: [], ...(mesh_rev !== undefined ? { mesh_rev } : {}) })

describe('carryPartObjects', () => {
  it('keeps the previous body when the rev is equal', () => {
    const previous = part('a', 'n:1')
    const incoming = part('a', 'n:1')

    const out = carryPartObjects({ a: incoming }, [{ a: previous }])
    expect(out.a).toBe(previous)
  })

  it('takes the incoming body when the rev changed', () => {
    const incoming = part('a', 'n:2')

    const out = carryPartObjects({ a: incoming }, [{ a: part('a', 'n:1') }])
    expect(out.a).toBe(incoming)
  })

  it('never carries a body without a rev', () => {
    const previous = part('a')
    const incoming = part('a')

    const out = carryPartObjects({ a: incoming }, [{ a: previous }])
    expect(out.a).toBe(incoming)
  })

  it('carries from the pick world when only it holds the matching rev', () => {
    const pickPart = part('a', 'n:1')
    const incoming = part('a', 'n:1')

    const out = carryPartObjects({ a: incoming }, [{ a: part('a', 'n:9') }, { a: pickPart }])
    expect(out.a).toBe(pickPart)
  })

  it('matches the rev only under the same part key', () => {
    const incoming = part('a', 'n:1')

    // The token belongs to part b's mesh; part a's mesh is new.
    const out = carryPartObjects({ a: incoming }, [{ b: part('b', 'n:1') }])
    expect(out.a).toBe(incoming)
  })

  it('carries each body on its own and leaves the others at their wire objects', () => {
    const kept = part('a', 'n:1')
    const changed = part('b', 'n:4')

    const out = carryPartObjects({ a: part('a', 'n:1'), b: changed }, [{ a: kept, b: part('b', 'n:3') }])
    expect(out.a).toBe(kept)
    expect(out.b).toBe(changed)
  })

  it('returns the incoming record unchanged when nothing is carried', () => {
    const incoming = { a: part('a', 'n:2') }

    expect(carryPartObjects(incoming, [{ a: part('a', 'n:1') }])).toBe(incoming)
  })
})

describe('meshSetChanged', () => {
  it('is false when every body key and token is unchanged', () => {
    expect(meshSetChanged({ a: part('a', 'n:1'), b: part('b', 'n:2') }, { a: part('a', 'n:1'), b: part('b', 'n:2') })).toBe(false)
  })

  it('is true when a token moved, a body appeared or disappeared, or a body has no token', () => {
    expect(meshSetChanged({ a: part('a', 'n:2') }, { a: part('a', 'n:1') })).toBe(true)
    expect(meshSetChanged({ a: part('a', 'n:1'), b: part('b', 'n:1') }, { a: part('a', 'n:1') })).toBe(true)
    expect(meshSetChanged({ a: part('a', 'n:1') }, { a: part('a', 'n:1'), b: part('b', 'n:1') })).toBe(true)
    expect(meshSetChanged({ a: part('a') }, { a: part('a') })).toBe(true)
    expect(meshSetChanged({ a: part('a', 'n:1') }, undefined)).toBe(true)
  })

  it('treats two empty body sets as unchanged and an emptied stack as changed', () => {
    expect(meshSetChanged({}, {})).toBe(false)
    expect(meshSetChanged({}, undefined)).toBe(false)
    expect(meshSetChanged({}, { a: part('a', 'n:1') })).toBe(true)
  })
})
