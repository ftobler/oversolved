// A constraint tile is a DOM box over the canvas, so it takes the pointer
// before the ID dispatcher sees it. When a slanted view puts a tile on another
// sketch point, that point could be neither hovered nor clicked.
//
// The rule: within the pick reach of a sketch point the pointer belongs to the
// point, everywhere else on the tile it belongs to the tile. The dispatcher
// publishes the one question (`pointAt`, its own click resolve), and each tile
// asks it for every event it gets. An event the point owns is handed to the
// canvas as if the tile were not there, so hover, click, drag, menu and every
// tool run their ordinary path and no selection logic lives here.

export type TileOwner = 'point' | 'tile'

export interface TilePointPort {
  canvas: HTMLCanvasElement
  /** Whether a click here would resolve to a sketch point. Null while the ID
   *  buffer is mid-rebuild and cannot tell. */
  pointAt: (e: { clientX: number; clientY: number }) => boolean | null
  clearHover: () => void
}

// One live port, like the live ID pipeline it answers from.
let livePort: TilePointPort | null = null

/** Returns the unpublish, identity-guarded so a remount cannot drop the newer port. */
export function publishTilePointPort(port: TilePointPort): () => void {
  livePort = port
  return () => { if (livePort === port) livePort = null }
}

/** Marks a tile's root element, so the pick readout can recognise one. */
export const CONSTRAINT_TILE_ATTRIBUTE = 'data-constraint-tile'

// The tile each handed-on event was taken from, for the pick readout.
const tileOfEvent = new WeakMap<Event, Element>()

/** The tile an event on the canvas was handed on from, or null for an ordinary one. */
export function tileHandedOn(e: Event): Element | null {
  return tileOfEvent.get(e) ?? null
}

function dispatchFromTile(port: TilePointPort, clone: Event, tile: Element): void {
  tileOfEvent.set(clone, tile)
  port.canvas.dispatchEvent(clone)
}

function pointerIdOf(e: MouseEvent): number | undefined {
  // Safari dispatches click as a plain MouseEvent without one.
  return (e as Partial<PointerEvent>).pointerId
}

export interface TilePointRoute {
  // The tile came under the pointer, by a move or by appearing below a resting
  // one. The canvas has just lost its hover to the tile, so a covered point
  // gets it back without waiting for a move.
  // The caller names the tile: React builds mouseenter from the mouseout of the
  // element the pointer came from, so the event's target can be the canvas.
  enter: (e: MouseEvent, tile: Element) => TileOwner
  // Decide one event. On 'point' it has already run on the canvas and the
  // original must go no further.
  route: (e: MouseEvent, tile: Element) => TileOwner
  // The pointer left the tile.
  leave: () => void
}

/** One tile's routing state: its last answer, and who owns the press under way. */
export function createTilePointRoute(): TilePointRoute {
  let last: TileOwner = 'tile'
  let press: { id: number | undefined; owner: TileOwner } | null = null
  let hoverHandedOn = false

  const ask = (e: MouseEvent): TileOwner => {
    const point = livePort?.pointAt(e) ?? null
    // A buffer that cannot tell keeps the last answer, as the canvas hover does.
    if (point !== null) last = point ? 'point' : 'tile'
    return last
  }

  const dropHover = () => {
    if (!hoverHandedOn) return
    hoverHandedOn = false
    livePort?.clearHover()
  }

  const decide = (e: MouseEvent): TileOwner => {
    // The owner of the press owns the gesture through its click, so a drag that
    // leaves the point's reach stays the point's. A new press, or a move with
    // no button held (the release happened elsewhere), ends the old one.
    if (e.type === 'pointerdown' || (e.type === 'pointermove' && e.buttons === 0)) press = null
    const id = pointerIdOf(e)
    const owner = press !== null && (id === undefined || id === press.id) ? press.owner : ask(e)
    if (e.type === 'pointerdown') press = { id, owner }
    if (e.type === 'click') press = null
    return owner
  }

  return {
    enter: (e, tile) => {
      if (press !== null) return press.owner  // the gesture's own moves carry the hover
      const owner = ask(e)
      if (owner === 'point' && livePort) {
        hoverHandedOn = true
        // Not bubbling: this is no pointer move, and only the dispatcher may
        // read it as one.
        dispatchFromTile(livePort, new PointerEvent('pointermove', {
          clientX: e.clientX, clientY: e.clientY, buttons: e.buttons, bubbles: false,
        }), tile)
      }
      return owner
    },
    route: (e, tile) => {
      const owner = decide(e)
      if (owner === 'tile' || !livePort) {
        if (e.type === 'pointermove') dropHover()
        return 'tile'
      }
      if (e.type === 'pointermove') hoverHandedOn = true
      // The event doubles as its own init: every field the listeners read
      // (pointer id and type, buttons, modifiers) is copied from it.
      const Ctor = e.constructor as new (type: string, init: MouseEventInit) => MouseEvent
      const clone = new Ctor(e.type, e)
      dispatchFromTile(livePort, clone, tile)
      if (clone.defaultPrevented) e.preventDefault()
      return 'point'
    },
    leave: () => {
      last = 'tile'
      dropHover()
    },
  }
}
