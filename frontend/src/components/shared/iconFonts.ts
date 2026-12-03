// The two Material Icons faces the app draws its icons with, self-hosted
// through @fontsource (main.tsx imports their CSS). Those faces declare
// `font-display: swap` and the browser fetches a face only once text first
// uses it, so without a preload every icon paints as its ligature word
// ("menu", "undo") until the font lands.
export const ICON_FONT_FAMILIES = ['Material Icons', 'Material Icons Outlined'] as const

interface FontFaceSetLike {
  load?: (font: string) => Promise<unknown>
}

/**
 * Requests both icon faces at startup, while the splash is up. Resolves when
 * both have loaded. Without `document.fonts` (a test DOM, an old browser)
 * there is nothing to wait for, so it resolves at once.
 */
export function preloadIconFonts(): Promise<unknown> {
  const fonts = (globalThis as { document?: { fonts?: FontFaceSetLike } }).document?.fonts
  const load = fonts?.load?.bind(fonts)
  if (!load) return Promise.resolve()
  // The size is only part of the shorthand; the match is on family, weight
  // (400, the faces' only one) and style.
  return Promise.all(ICON_FONT_FAMILIES.map(family => load(`24px "${family}"`)))
}
