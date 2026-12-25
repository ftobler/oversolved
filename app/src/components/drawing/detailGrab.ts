// What a press on a detail's circle takes hold of: its line resizes it, its
// letter and its middle move it.

export type DetailGrab = 'move' | 'resize'

export function detailGrabOf(target: EventTarget | null): DetailGrab {
  const moves = target instanceof Element && target.closest('text, .drawing-detail-middle') !== null
  return moves ? 'move' : 'resize'
}
