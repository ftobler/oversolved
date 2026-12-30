// What a press on a detail's circle takes hold of: its line resizes it, its
// middle moves it.

export type DetailGrab = 'move' | 'resize'

export function detailGrabOf(target: EventTarget | null): DetailGrab {
  const moves = target instanceof Element && target.closest('.drawing-detail-middle') !== null
  return moves ? 'move' : 'resize'
}
