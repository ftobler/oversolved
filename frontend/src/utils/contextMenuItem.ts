// The shape one menu entry has. It is data, not UI: it lives here so a pure
// builder (the assembly's row menus, which the tree and the viewport share
// without importing the component tree) can name its return type.

export interface ContextMenuItem {
  // The tile's accessible name and its hover label: the tile itself shows
  // only the icon.
  label: string
  onClick: () => void
  // Required: a TileMenu is a grid of icons, so an entry without one would be
  // an empty tile.
  icon: string
  // A destructive command (Delete): the tile and its label take the error
  // text colour.
  danger?: boolean
  // An unusable command keeps its slot and greys out instead of disappearing,
  // so the menu's shape never changes under the pointer.
  disabled?: boolean
}
