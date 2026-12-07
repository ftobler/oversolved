// The UI style study in design/ui-style-lit, read as text for the dev-only
// gallery. The study is the source; this module only finds its files and reads
// the card header each preview carries, so editing the study and reloading the
// page is the whole loop. Nothing here ships: the gallery route exists only
// under `vite dev` (App.tsx), and the build drops this chunk with it.
import robotoRegular from '@fontsource/roboto/400.css?url'
import robotoMedium from '@fontsource/roboto/500.css?url'
import robotoMono from '@fontsource/roboto-mono/400.css?url'
import tokensUrl from '../../../../design/ui-style-lit/tokens.css?url'
import bundleUrl from '../../../../design/ui-style-lit/components/bundle.css?url'
import overviewReadme from '../../../../design/ui-style-lit/README.md?raw'
import tokensCss from '../../../../design/ui-style-lit/tokens.css?raw'
import reconcileSheet from '../../../../design/ui-style-lit/RECONCILE.md?raw'

// design/ lies outside the dev server's watched root: edits to a known card
// reload, but a new card folder is not seen until this module is transformed
// again. Restart `just dev`, or save this file, after adding one.
const previews = import.meta.glob<string>(
  '../../../../design/ui-style-lit/components/*/preview.html',
  { query: '?raw', import: 'default', eager: true },
)
const readmes = import.meta.glob<string>(
  '../../../../design/ui-style-lit/components/*/README.md',
  { query: '?raw', import: 'default', eager: true },
)

export interface StudyCard {
  name: string
  group: string
  subtitle: string
  // The design tool's frame size; the iframe takes it so a preview lays out
  // at the width it was drawn for instead of the gallery column's.
  height: number
  width: number | null
  html: string
  readme: string | null
}

// The design tool's group order: foundations first, the viewport last.
const GROUP_ORDER = ['Cover', 'Foundations', 'Controls', 'Surfaces', 'Workbench', 'Status', 'Viewport']

// `<!-- @dsCard group="Controls" height=200 width=900 subtitle="..." -->` on a
// preview's first line. A card without a group is the study's cover.
export function parseCardMeta(html: string): Pick<StudyCard, 'group' | 'subtitle' | 'height' | 'width'> {
  const head = /<!--\s*@dsCard([^>]*)-->/.exec(html)?.[1] ?? ''
  const attr = (key: string): string | null => {
    const m = new RegExp(`${key}=(?:"([^"]*)"|(\\d+))`).exec(head)
    return m ? (m[1] ?? m[2]) : null
  }
  const width = attr('width')
  return {
    group: attr('group') ?? 'Cover',
    subtitle: attr('subtitle') ?? '',
    height: Number(attr('height') ?? 300),
    width: width === null ? null : Number(width),
  }
}

function componentName(path: string): string {
  const parts = path.split('/')
  return parts[parts.length - 2]
}

export function studyCards(): StudyCard[] {
  const readmeByName = new Map(Object.entries(readmes).map(([p, text]) => [componentName(p), text]))
  const cards = Object.entries(previews).map(([path, html]): StudyCard => {
    const name = componentName(path)
    return { name, html, readme: readmeByName.get(name) ?? null, ...parseCardMeta(html) }
  })
  const rank = (g: string) => {
    const i = GROUP_ORDER.indexOf(g)
    return i === -1 ? GROUP_ORDER.length : i
  }
  return cards.sort((a, b) => rank(a.group) - rank(b.group) || a.name.localeCompare(b.name))
}

// A preview is a whole document that expects the design tool to have linked
// the tokens and the component sheet. The iframe gets them here, with the app's
// self-hosted Roboto in place of the study's Google Fonts import, so the
// preview draws exactly as the study specifies and none of its sheets reach the
// page. The app carries the same tokens (components/shared/tokens.css), but not
// the study's `os-` and type classes.
export function previewDocument(html: string): string {
  const links = [robotoRegular, robotoMedium, robotoMono, tokensUrl, bundleUrl]
    .map((href) => `<link rel="stylesheet" href="${href}">`)
    .join('')
  return /<head[^>]*>/i.test(html)
    ? html.replace(/<head[^>]*>/i, (m) => m + links)
    : `<!doctype html><html><head>${links}</head><body>${html}</body></html>`
}

export interface StudyToken {
  name: string
  value: string
  note: string
}

// One row per `--name: value; /* note */` declaration in tokens.css, in file
// order, so the gallery's token table reads the file the study ships.
export function parseTokens(css: string): StudyToken[] {
  const rows: StudyToken[] = []
  const re = /(--[\w-]+)\s*:\s*([^;]+);[ \t]*(?:\/\*([\s\S]*?)\*\/)?/g
  for (let m = re.exec(css); m; m = re.exec(css)) {
    rows.push({ name: m[1], value: m[2].trim(), note: (m[3] ?? '').trim() })
  }
  return rows
}

export { overviewReadme, reconcileSheet, tokensCss }
