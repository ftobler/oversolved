// The sketch's plane pick failure names the pick the chip shows and never the
// raw ancestry query. Two cases matter: the query resolved to an edge (the
// reported bug) and the query resolved to nothing after an upstream edit. Both
// must read as a sentence about a pick, not as an id string.

import { describe, it, expect, vi } from 'vitest'
import { Repository, makeAncestryQuery } from '../../query'
import { resolveSketchPlane } from '../postRegister'

const FEATURES = {
  sk4: { id: 'sk4', kind: 'sketch', label: 'sketch 4' },
  ex2: { id: 'ex2', kind: 'extrude', label: 'extrude 2' },
}

function thrownQueryMessage(error: Error): string {
  return error.message
}

describe('resolveSketchPlane pick message', () => {
  it('names an edge pick instead of printing its query', () => {
    const repo = new Repository()
    repo.registerAncestor(['@sk4/e1'], {
      type: 'straightedge',
      start: [0, 0, 0],
      end: [10, 0, 0],
    })
    const query = makeAncestryQuery(['@sk4/e1'], 'straightedge')
    let message = ''
    try {
      resolveSketchPlane(query, repo, { sketchId: 'sk4', featuresById: FEATURES })
    } catch (error) {
      message = thrownQueryMessage(error as Error)
    }
    expect(message).toBe(
      'the plane pick, Edge of sketch 4, is an edge, not a plane or a flat face; pick a plane or a flat face',
    )
    // The sentence itself uses a semicolon as punctuation; what must not
    // appear is the query's `?...;@...` shape.
    expect(message).not.toContain('?')
    expect(message).not.toContain('@')
    expect(message).not.toContain(';@')
  })

  it('says a vanished face pick no longer resolves and offers the re-pick', () => {
    const repo = new Repository()
    const query = makeAncestryQuery(['@ex2/face'], 'flatface')
    let message = ''
    try {
      resolveSketchPlane(query, repo, { sketchId: 'sk4', featuresById: FEATURES })
    } catch (error) {
      message = thrownQueryMessage(error as Error)
    }
    expect(message).toBe(
      'the plane pick, Face of extrude 2, no longer resolves; the face it named is gone. Pick the plane again',
    )
    expect(message).not.toContain('?')
    expect(message).not.toContain('@')
    expect(message).not.toContain(';@')
  })

  it('drops a thrown reason that is itself a raw query', () => {
    const repo = new Repository()
    vi.spyOn(repo, 'queryPlane').mockImplementation(() => {
      throw new Error("query '?1;@ex2:flatface' matched nothing")
    })
    const query = makeAncestryQuery(['@ex2/face'], 'flatface')
    let message = ''
    try {
      resolveSketchPlane(query, repo, { sketchId: 'sk4', featuresById: FEATURES })
    } catch (error) {
      message = thrownQueryMessage(error as Error)
    }
    expect(message).toBe(
      'the plane pick, Face of extrude 2, no longer resolves; the face it named is gone. Pick the plane again',
    )
    expect(message).not.toContain('?')
    expect(message).not.toContain('@')
    expect(message).not.toContain(';@')
  })

  it('keeps a thrown reason that names a cause without a query', () => {
    const repo = new Repository()
    vi.spyOn(repo, 'queryPlane').mockImplementation(() => {
      throw new Error('the face is ambiguous')
    })
    const query = makeAncestryQuery(['@ex2/face'], 'flatface')
    expect(() => resolveSketchPlane(query, repo, { sketchId: 'sk4', featuresById: FEATURES }))
      .toThrow('Pick the plane again (the face is ambiguous)')
  })
})
