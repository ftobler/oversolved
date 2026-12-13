// What "settled" means for the dev bridge: the solve finishing is only half of
// it. When `session.idle()` resolves, the solved mesh is in the store, but the
// viewport has not necessarily re-rendered, so the ID registration effects have
// not republished the probe and the ID target may still hold the previous
// solve's pixels. A caller that clicks or reads a pick right then would get a
// stale answer. This module waits that hand-off out, bounded, and reports what
// it saw when the bound expired.

/** Where one settle wait ended. JSON-safe: `inspect().probe.settle` carries it. */
export interface ProbeSettleFacts {
  // The probe revision the wait started from, read before the solve was awaited.
  from: number
  revision: number
  // Whether any publisher republished the probe during the wait: the solve's
  // mesh reached the probe. False is normal for a solve that changed nothing.
  republished: boolean
  // Whether the ID target had been redrawn: a dirty target answers every
  // resolve from the previous solve's pixels. Null means no live pipeline, so
  // there is no pick pass to be stale (a headless or Viewport-less host).
  pickBufferClean: boolean | null
  // Rendered frames the wait actually took (1..maxFrames).
  frames: number
}

export interface ProbeSettleDeps {
  revision: () => number
  // Null when no pipeline is mounted.
  isPickBufferDirty?: () => boolean | null
  // One rendered frame (requestAnimationFrame in the page).
  nextFrame: () => Promise<void>
  // How many frames a solve's republish may take. A hand-off needs the store
  // write, a React commit, the registration effect and one ID render behind it,
  // so two frames is the floor and three the usual case.
  maxFrames?: number
}

export const PROBE_SETTLE_FRAMES = 4

/**
 * Wait, bounded, for the probe to catch up with a solve that started at
 * revision `from`. Stops as soon as a publisher has republished AND the ID
 * target is clean; either condition alone keeps waiting until the frame bound,
 * and the returned facts say which one was still missing.
 *
 * Never rejects and never throws: an unsettled probe is data for the caller
 * (`inspect().probe.settle`), not a bridge failure.
 */
export async function settleProbe(
  deps: ProbeSettleDeps,
  from: number = deps.revision(),
): Promise<ProbeSettleFacts> {
  const maxFrames = Math.max(1, deps.maxFrames ?? PROBE_SETTLE_FRAMES)
  const readClean = (): boolean | null => {
    if (!deps.isPickBufferDirty) return null
    const dirty = deps.isPickBufferDirty()
    return dirty === null ? null : !dirty
  }
  let revision = from
  let pickBufferClean = readClean()
  for (let frames = 1; frames <= maxFrames; frames++) {
    await deps.nextFrame()
    revision = deps.revision()
    pickBufferClean = readClean()
    if (revision !== from && pickBufferClean !== false) {
      return { from, revision, republished: true, pickBufferClean, frames }
    }
  }
  return {
    from,
    revision,
    republished: revision !== from,
    pickBufferClean,
    frames: maxFrames,
  }
}
