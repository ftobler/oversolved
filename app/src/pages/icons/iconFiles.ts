// The icon set the /docs/icons page shows: the generator's output
// (oversolved/icons/ -> src/assets/icons via `just icons`), shipped with the
// docs.
const appUrls = import.meta.glob<string>('../../assets/icons/*.svg', {
  query: '?url',
  import: 'default',
  eager: true,
})

export interface IconFile {
  name: string
  url: string
  // The generator names icons by family (`feature-fillet`, `toolbar-line`);
  // the family is the part before the first dash.
  family: string
}

function stem(path: string): string {
  const file = path.slice(path.lastIndexOf('/') + 1)
  return file.slice(0, file.lastIndexOf('.'))
}

export function appFamily(name: string): string {
  const dash = name.indexOf('-')
  return dash === -1 ? name : name.slice(0, dash)
}

function toFiles(urls: Record<string, string>, family: (name: string) => string): IconFile[] {
  return Object.entries(urls)
    .map(([path, url]) => {
      const name = stem(path)
      return { name, url, family: family(name) }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

export const appIcons: IconFile[] = toFiles(appUrls, appFamily)

// A case-insensitive filter over names, with every word required: "fillet"
// finds `feature-fillet`.
export function matchIcons(icons: IconFile[], query: string): IconFile[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return words.length === 0 ? icons : icons.filter((i) => words.every((w) => i.name.toLowerCase().includes(w)))
}

// Families in the order of first appearance, each with its icons.
export function groupByFamily(icons: IconFile[]): [string, IconFile[]][] {
  const groups = new Map<string, IconFile[]>()
  for (const icon of icons) {
    const list = groups.get(icon.family) ?? []
    list.push(icon)
    groups.set(icon.family, list)
  }
  return [...groups.entries()]
}
