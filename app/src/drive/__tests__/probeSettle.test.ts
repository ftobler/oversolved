// @vitest-environment node

import { describe, it, expect } from 'vitest'
import { PROBE_SETTLE_FRAMES, settleProbe, type ProbeSettleDeps } from '../probeSettle'

/**
 * A solve settling is not the whole hand-off: the viewport still has to
 * re-render, republish the probe and redraw the ID target. This wait is bounded
 * and reports what it saw, so a caller can tell "the viewport caught up" from
 * "nothing happened" (a paint-only edit) and from "the target is still stale".
 */

function deps(revisions: number[], overrides: Partial<ProbeSettleDeps> = {}): ProbeSettleDeps {
  let frame = 0
  return {
    revision: () => revisions[Math.min(frame++, revisions.length - 1)],
    isPickBufferDirty: () => false,
    nextFrame: () => Promise.resolve(),
    ...overrides,
  }
}

describe('settleProbe', () => {
  it('stops as soon as the probe republishes and the pick buffer is clean', async () => {
    // The first frame still shows the pre-republish revision; the second is the
    // registration effect's republish.
    const facts = await settleProbe(deps([0, 1, 1, 1, 1]), 0)
    expect(facts).toEqual({
      from: 0, revision: 1, republished: true, pickBufferClean: true, frames: 2,
    })
  })

  it('keeps waiting while the ID target is still dirty', async () => {
    // Clean from the second rendered frame on.
    let frames = 0
    const facts = await settleProbe({
      revision: () => 1,
      isPickBufferDirty: () => frames < 2,
      nextFrame: () => { frames++; return Promise.resolve() },
    }, 0)
    expect(facts).toMatchObject({ republished: true, pickBufferClean: true, frames: 2 })
  })

  it('gives up at the frame bound and reports a target that never came clean', async () => {
    const facts = await settleProbe(
      deps([1], { isPickBufferDirty: () => true }),
      0,
    )
    expect(facts).toMatchObject({ republished: true, pickBufferClean: false, frames: PROBE_SETTLE_FRAMES })
  })

  it('reports no republish for a solve that changed nothing', async () => {
    const facts = await settleProbe(deps([5, 5, 5, 5, 5]), 5)
    expect(facts).toEqual({
      from: 5, revision: 5, republished: false, pickBufferClean: true, frames: PROBE_SETTLE_FRAMES,
    })
  })

  it('reports a missing pick pipeline rather than a clean buffer', async () => {
    const facts = await settleProbe(deps([0, 1], { isPickBufferDirty: () => null }), 0)
    expect(facts.pickBufferClean).toBeNull()
  })

  it('honours a caller-supplied frame bound', async () => {
    const frames: number[] = []
    const facts = await settleProbe({
      revision: () => 0,
      nextFrame: () => { frames.push(0); return Promise.resolve() },
      maxFrames: 2,
    }, 0)
    expect(frames).toHaveLength(2)
    expect(facts.frames).toBe(2)
  })
})
