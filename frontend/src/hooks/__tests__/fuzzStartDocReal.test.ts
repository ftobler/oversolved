// @vitest-environment node
//
// The session fuzz start document has to build at least one body. The union
// document is deliberately incoherent (many features name picks no example
// authors), but its sole extrude used to name an open sketch and a second
// sketch that did not exist, so every seed replayed over an empty build while
// the suite reported green. These tests pin the fixture's shape and its real
// build, and prove the no-body check is not vacuous by building the state it
// must reject.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { loadOcc } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { setSolveLocalsForTest } from '@/kernel/solveLocally'
import { setSketchSolver, resetSketchSolver } from '@/kernel/features/sketch'
import { makeDoc, makeSketch } from '@/utils/core/testFixture'
import { initialFuzzDoc } from './fuzzHarness'
import { partIdsOf, buildStartDoc, featureException } from './fuzzStartDoc'

const oc = await loadOcc()
const solveBytes = loadSolver()

// The pre-fix pick shape: an open two-line sketch plus a pick (`@sk2`) no
// example authors. `operation: 'new'` is set on purpose, so this isolates the
// pick failure from the operation failure in the test below.
function openProfileDoc(): PartDoc {
  return makeDoc(
    makeSketch('sk1', {
      entities: [{ id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }],
      initial: { l1: [0, 0, 10, 0], l2: [0, 5, 10, 5] },
    }),
    {
      id: 'ex1', kind: 'extrude',
      extrude: { sketch: ['@sk1', '@sk2'], distance: 10, direction: 'normal', operation: 'new' },
    },
  )
}

describe('the session fuzz start document', () => {
  it('gives its extrude a closed profile the merge cannot shadow', () => {
    const doc = initialFuzzDoc()
    const extrude = doc.features?.find(feature => feature.id === 'ex1')
    expect(extrude?.kind).toBe('extrude')
    if (extrude?.kind !== 'extrude') return
    expect(extrude.extrude.operation).toBe('new')
    expect(extrude.extrude.sketch).toEqual(['@exsk1'])

    const profile = doc.features?.find(feature => feature.id === 'exsk1')
    expect(profile?.kind).toBe('sketch')
    if (profile?.kind !== 'sketch') return
    expect(profile.entities?.map(entity => entity.kind)).toContain('circle')

    // A pick only resolves backwards, so the profile has to precede its user.
    const ids = doc.features?.map(feature => feature.id) ?? []
    expect(ids.indexOf('exsk1')).toBeGreaterThanOrEqual(0)
    expect(ids.indexOf('exsk1')).toBeLessThan(ids.indexOf('ex1'))
  })
})

describe.skipIf(!oc || !solveBytes)('the start document build (real kernel)', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })

  afterAll(() => {
    setSolveLocalsForTest(null)
    resetSketchSolver()
  })

  it('builds the extrude body', async () => {
    setSolveLocalsForTest(loadOcc)
    const response = await buildStartDoc()
    expect(response).not.toBeNull()
    if (response === null) return
    expect(partIdsOf(response)).toContain('body_ex1')
  })

  it('finds no body when the extrude names a sketch no example authors', async () => {
    setSolveLocalsForTest(loadOcc)
    const response = await buildStartDoc(openProfileDoc())
    expect(response).not.toBeNull()
    if (response === null) return
    // The pre-fix pick shape: the second pick does not resolve, so the
    // extrude never runs. This is the regression the preflight has to catch.
    expect(partIdsOf(response)).toEqual([])
    expect(featureException(response, 'ex1')).toMatch(/sketch this pick names no longer resolves/)
  })

  it('finds no body when a closed profile is extended without operation: new', async () => {
    setSolveLocalsForTest(loadOcc)
    const doc = makeDoc(
      makeSketch('exsk1', {
        entities: [{ id: 'excirc1', kind: 'circle' }],
        initial: { excirc1: [5, 5, 3] },
      }),
      {
        id: 'ex1', kind: 'extrude',
        extrude: { sketch: ['@exsk1'], distance: 10, direction: 'normal' },
      },
    )
    const response = await buildStartDoc(doc)
    expect(response).not.toBeNull()
    if (response === null) return
    // The implicit default is `add`, which needs a part to extend; without
    // `operation: 'new'` the profile resolves but still yields no body.
    expect(partIdsOf(response)).toEqual([])
    expect(featureException(response, 'ex1')).toMatch(/add has no existing part to extend/)
  })
})
