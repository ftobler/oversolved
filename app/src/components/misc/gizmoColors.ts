// The gizmo's two greys in one place: the 2D cube canvas paints with them, and
// the corner buttons' CSS custom properties are set from them, so the DOM
// glyphs and the cube's furniture match by construction (the memory rule: match
// by shared constant, never by eyedropper). They are plain rgba strings rather
// than CSS variables because a canvas fill only takes a colour string.
export const GIZMO_COLOR_FACE = 'rgba(255,255,255,0.15)'
export const GIZMO_COLOR_HOVER = 'rgba(255,255,255,0.5)'
