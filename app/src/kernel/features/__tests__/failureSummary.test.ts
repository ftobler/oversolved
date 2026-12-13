// @vitest-environment node
//
// The copy-failure summary as a rule: a pattern that refuses many copies for
// the same reason says so in one segment. The gear case printed nineteen
// near-identical refusals on one line (user review 2026-12-13: one or two
// lines), and their reasons differ only in the kernel's float tail, so the
// grouping key is the message skeleton with its decimals blanked, never the
// whole string. Pure: the join sites in patternFeature.ts are the callers.

import { describe, it, expect } from 'vitest'
import { summarizeCopyFailures } from '../failureSummary'

const MISS = 'cut does not intersect any target part - nothing to remove'

/** Today's boolean refusal: the shape whose numbers jitter between copies. */
const gear = (volume: string, operandSum: string): string =>
  `boolean fuse: the kernel returned an unsound result (volume ${volume} exceeds the operand sum ${operandSum}). ` +
  'The two shapes probably touch in an exact tangency the kernel cannot resolve; nudge one of them off the ' +
  'coincident radius or plane and rebuild.'

/** The re-worded through_all refusal: one label shape, no noun prefix. */
const throughAll = (copy: number): string =>
  `copy ${copy} (source h1): turns the through_all hole's drill axis, so its bore cannot span the body with ` +
  "the tool's one span; keep the drill axis parallel or use a blind hole"

describe('summarizeCopyFailures', () => {
  it('collapses consecutive copies with an identical reason into one range', () => {
    expect(summarizeCopyFailures([`copy 2: ${MISS}`, `copy 3: ${MISS}`]))
      .toBe(`copies 2-3 failed: ${MISS}`)
  })

  it('groups reasons that differ only in their decimal numbers', () => {
    // The gear case: the kernel volume and the operand sum both jitter in the
    // last digits between copies, so the strings never matched exactly.
    const first = `copy 2: ${gear('235.24287930941384', '235.24255602017806')}`
    const second = `copy 3: ${gear('235.24342736396238', '235.24255602017803')}`
    const summary = summarizeCopyFailures([first, second])
    expect(summary).toBe(`copies 2-3 failed: ${gear('235.24287930941384', '235.24255602017806')}`)
    expect(summary).not.toContain('235.24342736396238')
  })

  it('compresses the range across gaps', () => {
    expect(summarizeCopyFailures([`copy 2: ${MISS}`, `copy 4: ${MISS}`]))
      .toBe(`copies 2, 4 failed: ${MISS}`)
    expect(summarizeCopyFailures([`copy 2: ${MISS}`, `copy 3: ${MISS}`, `copy 7: ${MISS}`]))
      .toBe(`copies 2-3, 7 failed: ${MISS}`)
  })

  it('leaves a single failure exactly as the push site wrote it', () => {
    const entry = `copy 3: ${MISS}`
    expect(summarizeCopyFailures([entry])).toBe(entry)
  })

  it('keeps distinct reasons apart, in first-appearance order', () => {
    const other = 'the copy removed all of part body_ex_plate'
    expect(summarizeCopyFailures([`copy 2: ${MISS}`, `copy 3: ${other}`, `copy 4: ${MISS}`]))
      .toBe(`copies 2, 4 failed: ${MISS}; copy 3: ${other}`)
  })

  it('never merges the same copy number under two source labels', () => {
    expect(summarizeCopyFailures([
      `copy 2 (source body_slot_a): ${MISS}`,
      `copy 2 (source body_slot_b): ${MISS}`,
    ])).toBe(`copy 2 (source body_slot_a): ${MISS}; copy 2 (source body_slot_b): ${MISS}`)
  })

  it('passes an entry without a copy label through where it first appeared', () => {
    expect(summarizeCopyFailures([
      'the pattern had no target body left',
      `copy 1: ${MISS}`,
      'a second note with no label',
    ])).toBe(`the pattern had no target body left; copy 1: ${MISS}; a second note with no label`)
  })

  it('returns an empty string for no failures', () => {
    expect(summarizeCopyFailures([])).toBe('')
  })

  it('keeps integers as written, so refusals on different ids stay apart', () => {
    // The identities live in the integers: the part id, the edge number, the
    // count. Merging them would hide which one failed.
    expect(summarizeCopyFailures([
      'copy 2: part body_ex1_2 could not be split',
      'copy 3: part body_ex1_3 could not be split',
    ])).toBe('copy 2: part body_ex1_2 could not be split; copy 3: part body_ex1_3 could not be split')
    // The same integer identity with a jittering float tail does group.
    expect(summarizeCopyFailures([
      'copy 2: edge 7 is only 1.5000000000000002 long',
      'copy 3: edge 7 is only 1.5000000000000007 long',
    ])).toBe('copies 2-3 failed: edge 7 is only 1.5000000000000002 long')
  })

  it('prints a copy that failed on two targets once in the range', () => {
    // applyCopiesToTarget runs per target body and the label carries no
    // target, so the same copy arrives twice with the same text.
    const entry = `copy 2: ${MISS}`
    expect(summarizeCopyFailures([entry, entry])).toBe(entry)
  })

  it('groups the through_all refusal without repeating the feature noun', () => {
    const summary = summarizeCopyFailures([2, 3, 4, 5, 6, 7, 8].map(throughAll))
    expect(summary).toBe(
      "copies 2-8 (source h1) failed: turns the through_all hole's drill axis, so its bore cannot span the " +
        "body with the tool's one span; keep the drill axis parallel or use a blind hole",
    )
    expect(summary).not.toContain('pattern:')
  })
})
