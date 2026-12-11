// The brand study in design/brand, read for the dev-only /brand gallery. The
// study page is a design tool export that runs its own small React runtime
// (support.js, vendor/) from beside it; the gallery draws it in an iframe whose
// base is the study folder, so those scripts load from there unchanged.
import studyHtml from '../../../../design/brand/Brand.dc.html?raw'
import supportUrl from '../../../../design/brand/support.js?url'
import brandReadme from '../../../../design/brand/README.md?raw'
// The study's two faces, self-hosted (dev dependencies: only this gallery uses
// them; the app's mark is outlined and ships no Montserrat).
import montserrat800 from '@fontsource/montserrat/800.css?url'
import spaceGrotesk500 from '@fontsource/space-grotesk/500.css?url'
import spaceGrotesk700 from '@fontsource/space-grotesk/700.css?url'

const STUDY_FONTS = [montserrat800, spaceGrotesk500, spaceGrotesk700]

// The design tool's preview frame, from the page's `$preview` props.
export function previewSize(html: string): { width: number; height: number } {
  const props = /data-props='([^']*)'/.exec(html)?.[1]
  const preview = props ? (JSON.parse(props) as { $preview?: { width?: number; height?: number } }).$preview : undefined
  return { width: preview?.width ?? 1280, height: preview?.height ?? 1400 }
}

// The export links Montserrat and Space Grotesk from Google Fonts. The app
// fetches nothing from a CDN, so that link is swapped for the same faces from
// @fontsource. The base is the study page's own
// URL, not its folder: relative script paths resolve the same either way, and
// the runtime names its root document from the base, so a folder base sent it
// looking for siblings that do not exist (404s in the console).
// The script paths are made absolute as well: the srcdoc's preload scan can
// resolve `./vendor/...` against the gallery's URL before the base applies.
// An empty `__resources` map stops the runtime refetching its own page, which
// a srcdoc frame cannot do (about:srcdoc); the page has no siblings to look up.
export function brandDocument(html: string, base: string): string {
  const folder = base.slice(0, base.lastIndexOf('/') + 1)
  const fonts = STUDY_FONTS.map((href) => `<link rel="stylesheet" href="${href}">`).join('')
  return html
    .replace(/<link[^>]*fonts\.googleapis\.com[^>]*>/gi, fonts)
    .replace(/src="\.\//g, `src="${folder}`)
    .replace(/<head[^>]*>/i, (m) => `${m}<base href="${base}"><script>window.__resources = {}</script>`)
}

export function studyBase(): string {
  return supportUrl.slice(0, supportUrl.lastIndexOf('/') + 1)
}

export { brandReadme, studyHtml }
