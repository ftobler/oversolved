// The one encoding of an icon URL into the `--icon-url` property <Icon> sets
// (Icon.css turns it into the mask), and its reading back. Tests and any other
// code that need "which icon is this span" read it here instead of parsing the
// style string themselves.

/** The CSS url() token for an icon URL; quoted because Vite inlines small SVGs as data URIs. */
export function iconMaskUrl(src: string): string {
  return `url("${src.replace(/"/g, '%22')}")`
}

/** The icon URL an <Icon> span carries, or null for an element that is not one. */
export function iconMaskSrc(el: Element | null | undefined): string | null {
  if (!(el instanceof HTMLElement)) return null
  const token = el.style.getPropertyValue('--icon-url')
  const match = /^url\("(.*)"\)$/.exec(token.trim())
  return match ? match[1].replace(/%22/g, '"') : null
}
