// The seam-silhouette finding is a pure decision over silhouette pieces. A
// hidden piece cannot vouch for a visible silhouette, a dropped sewn piece must
// not be masked by one, and visible sharp geometry proves the view was not
// empty (a cone seen down its axis).

import { describe, expect, it } from 'vitest'
import { seamSilhouetteNote } from '../projectViews'
import { HLR_OUTLINE, HLR_SEWN, HLR_VISIBLE } from '../types'

const VISIBLE_SEWN = HLR_VISIBLE | HLR_SEWN
const VISIBLE_OUTLINE = HLR_VISIBLE | HLR_OUTLINE
const HIDDEN_SEWN = HLR_SEWN
const HIDDEN_OUTLINE = HLR_OUTLINE

describe('seamSilhouetteNote', () => {
  it('names a view whose dropped silhouette has no visible survivor', () => {
    expect(seamSilhouetteNote(2, [{ cls: VISIBLE_SEWN, dropped: true }], 0)?.code).toBe('seam-silhouette')
  })

  it('a hidden kept piece does not suppress the note', () => {
    const note = seamSilhouetteNote(0, [
      { cls: VISIBLE_SEWN, dropped: true },
      { cls: HIDDEN_SEWN, dropped: false },
      { cls: HIDDEN_OUTLINE, dropped: false },
    ], 0)
    expect(note?.code).toBe('seam-silhouette')
  })

  it('a visible kept outline suppresses the note', () => {
    expect(seamSilhouetteNote(0, [
      { cls: VISIBLE_SEWN, dropped: true },
      { cls: VISIBLE_OUTLINE, dropped: false },
    ], 0)).toBeNull()
  })

  it('a visible kept sewn piece suppresses the note', () => {
    expect(seamSilhouetteNote(0, [
      { cls: VISIBLE_OUTLINE, dropped: true },
      { cls: VISIBLE_SEWN, dropped: false },
    ], 0)).toBeNull()
  })

  it('visible sharp geometry suppresses the note: the view was not empty', () => {
    expect(seamSilhouetteNote(0, [{ cls: VISIBLE_SEWN, dropped: true }], 4)).toBeNull()
  })

  it('no dropped silhouette means no note', () => {
    expect(seamSilhouetteNote(0, [{ cls: VISIBLE_SEWN, dropped: false }], 0)).toBeNull()
  })

  it('a dropped hidden piece is not a lost visible silhouette', () => {
    expect(seamSilhouetteNote(0, [{ cls: HIDDEN_SEWN, dropped: true }], 0)).toBeNull()
  })
})
