// A `?` query can name either a sketch area or a part face. The area form is a
// pick on the fill inside a sketch region, so it narrows to the one curve that
// bounds it; a part face names the sketch it was swept from only as ancestry
// and must never be read as a pick on one of those curves.

import { describe, it, expect } from 'vitest'
import { pickedSketchEntity } from '@/kernel/features/shared/partRef'
import { makeAncestryQuery } from '@/kernel/query'

const SKETCHES = new Set(['sk1'])

// The +X side of the report's box after two revolves, verbatim from
// bugreports/20261213_1708_revolve3.md. The face is swept from one line of sk1,
// so ancestry narrowing finds sk1 and CBwI0hYnpud6k1Be.
const REPORT_FACE =
  '?15,19,9,15,7;@u|u_2e17e10813201fe8@KHkeUPuFJXmUr2p0MdjBdSs8@body_ex1' +
  '@sk1/CBwI0hYnpud6k1Be@cls_xp:flatface'

// A cylinder face of an extrude from a sketch circle: the same shape of
// ancestry, one circle instead of one line.
const CYLINDER_FACE = makeAncestryQuery(
  ['@ex1', '@body_ex1', '@sk1/c1', '@cls_xp'],
  'cylinderface',
)

function areaOf(eids: string[]): string {
  return makeAncestryQuery([...eids.map((eid) => `@sk1/${eid}`), 'surface:0', '@sk1'], 'flatface')
}

describe('pickedSketchEntity', () => {
  it('reads a part face as a part pick, not as its source sketch entity', () => {
    // The face's ancestry names a line of sk1, but a click on a body face is not
    // a click on that line: narrowing it made every side face of a line-based
    // extrude a "line has no area" profile pick.
    expect(pickedSketchEntity(REPORT_FACE, SKETCHES)).toBeNull()
    expect(pickedSketchEntity(CYLINDER_FACE, SKETCHES)).toBeNull()
  })

  it('still narrows a sketch area of a lone circle', () => {
    expect(pickedSketchEntity(areaOf(['c1']), SKETCHES)).toEqual({ sketchId: 'sk1', entityId: 'c1' })
  })

  it('still leaves a region bounded by several entities alone', () => {
    expect(pickedSketchEntity(areaOf(['l1', 'l2', 'l3', 'l4']), SKETCHES)).toBeNull()
  })

  it('still narrows a direct entity pick', () => {
    expect(pickedSketchEntity('entity:sk1:l1', SKETCHES)).toEqual({ sketchId: 'sk1', entityId: 'l1' })
    expect(pickedSketchEntity('vertex:sk1:c1:center', SKETCHES)).toEqual({ sketchId: 'sk1', entityId: 'c1' })
  })

  it('leaves a whole-sketch ref and an unknown sketch alone', () => {
    expect(pickedSketchEntity('$sk1', SKETCHES)).toBeNull()
    expect(pickedSketchEntity(areaOf(['c1']), new Set(['sk2']))).toBeNull()
  })
})
