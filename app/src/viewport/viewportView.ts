// How the user is looking at the model right now, for a reader outside the
// Canvas (the bug report). The viewport installs a function and nothing is
// published while the camera moves: the pose is read only when somebody asks.
// React-free and three-free, so a store can ask without a viewport.

type Vec3 = [number, number, number]

export interface ViewportView {
  position: Vec3
  target: Vec3
  // Screen up in world space, so a rolled view can be reproduced.
  up: Vec3
  zoom: number
  projection: 'parallel' | 'perspective'
  // The canvas in CSS pixels.
  width: number
  height: number
}

let reader: (() => ViewportView | null) | null = null

/**
 * Install the mounted viewport's reader. Returns an uninstall that only clears
 * the slot while it still holds this reader, so a late unmount cannot remove
 * its successor's.
 */
export function setViewportViewReader(next: () => ViewportView | null): () => void {
  reader = next
  return () => {
    if (reader === next) reader = null
  }
}

/** The current view, or null when no viewport is mounted. */
export function readViewportView(): ViewportView | null {
  return reader?.() ?? null
}
