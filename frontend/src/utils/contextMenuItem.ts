// The shape one context-menu entry has. It is data, not UI: it lives here so a
// pure builder (the assembly's row menus, which the tree and the viewport share
// without importing the component tree) can name its return type. The
// RightClickMenu component re-exports it for the callers that build a board
// beside it.

export interface ContextMenuItem {
  label: string
  onClick: () => void
  icon?: string
  className?: string
  // An unusable command keeps its slot and greys out instead of disappearing,
  // so the menu's shape never changes under the pointer.
  disabled?: boolean
}
