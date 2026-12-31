// Builds the optional static gallery for Oversolved Lit into _site/.
// The design files themselves need no build: every preview already links its
// own sheets and fonts. This script only arranges an overview, one page per
// card, a tokens table and an icon grid with the same relative links, so the
// output can be served from any subpath (GitHub Pages under /<repo>/ included).
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { marked } from 'marked'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, '_site')
const COMPONENTS = join(ROOT, 'components')
const ICONS = join(ROOT, 'assets', 'Icons')
const GROUP_ORDER = ['Cover', 'Foundations', 'Controls', 'Surfaces', 'Workbench', 'Status', 'Viewport']

const escapeHtml = (value) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')

function parseCardMeta(html) {
  const head = /<!--\s*@dsCard([^>]*)-->/.exec(html)?.[1] ?? ''
  const attr = (key) => {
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

function readCards() {
  const dirs = readdirSync(COMPONENTS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
  const cards = dirs.map((name) => {
    const html = readFileSync(join(COMPONENTS, name, 'preview.html'), 'utf8')
    let readme = ''
    try {
      readme = readFileSync(join(COMPONENTS, name, 'README.md'), 'utf8')
    } catch {
      // The cover card is only a picture and has no README.
    }
    return { name, html, readme, ...parseCardMeta(html) }
  })
  const rank = (group) => {
    const i = GROUP_ORDER.indexOf(group)
    return i === -1 ? GROUP_ORDER.length : i
  }
  return cards.sort((a, b) => rank(a.group) - rank(b.group) || a.name.localeCompare(b.name))
}

function parseTokens(css) {
  const rows = []
  const re = /(--[\w-]+)\s*:\s*([^;]+);[ \t]*(?:\/\*([\s\S]*?)\*\/)?/g
  for (let m = re.exec(css); m; m = re.exec(css)) {
    rows.push({ name: m[1], value: m[2].trim(), note: (m[3] ?? '').trim() })
  }
  return rows
}

function paintValue(value, byName, seen = new Set()) {
  const ref = /^var\((--[\w-]+)\)$/.exec(value.trim())
  if (ref) {
    if (seen.has(ref[1])) return null
    seen.add(ref[1])
    const target = byName.get(ref[1])
    return target ? paintValue(target.value, byName, seen) : null
  }
  return /^(#|rgba?\(|hsla?\()/.test(value.trim()) ? value.trim() : null
}

const SITE_CSS = `
:root { color-scheme: dark; }
html { background: var(--bg); }
body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  grid-template-columns: 220px minmax(0, 1fr);
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 20px;
  -webkit-font-smoothing: antialiased;
}
a { color: var(--accent); text-decoration: underline; text-underline-offset: 2px; }
a:hover { filter: brightness(1.15); }
.site-nav {
  position: sticky;
  top: 0;
  height: 100vh;
  overflow-y: auto;
  padding: 20px 10px 32px;
  background: var(--chrome);
  box-shadow: inset -1px 0 0 var(--edge);
}
.site-brand {
  padding: 4px 10px 16px;
  font-size: 16px;
  font-weight: 500;
  color: var(--text);
  text-decoration: none;
}
.site-group { margin-top: 14px; }
.site-group-title {
  padding: 4px 10px 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-3);
}
.site-nav a.site-link {
  display: block;
  padding: 5px 10px;
  border-radius: var(--radius-control-sm);
  color: var(--text-2);
  text-decoration: none;
  overflow-wrap: anywhere;
}
.site-nav a.site-link:hover { background: var(--raised); color: var(--text); filter: none; }
.site-nav a.site-link.active { background: var(--select-bg); color: var(--text); }
.site-main { min-width: 0; padding: 28px 40px 64px; }
.site-main > * { max-width: 960px; }
.page-head { margin-bottom: 20px; }
.page-head h1 { margin: 0; font-size: 24px; line-height: 30px; font-weight: 500; }
.page-head p { margin: 6px 0 0; color: var(--text-2); }
.crumb { margin: 0 0 6px; font-size: 12px; color: var(--text-3); }
.md { min-width: 0; color: var(--text); }
.md h1 { font-size: 24px; line-height: 30px; font-weight: 500; margin: 0 0 14px; }
.md h2 { font-size: 18px; line-height: 24px; font-weight: 500; margin: 28px 0 8px; }
.md h3 { font-size: 15px; line-height: 22px; font-weight: 500; margin: 20px 0 6px; }
.md p, .md ul, .md ol { margin: 8px 0; }
.md ul, .md ol { padding-left: 22px; }
.md li { margin: 3px 0; }
.md code {
  display: inline;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--well);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.md pre {
  max-width: 100%;
  overflow-x: auto;
  padding: 12px 14px;
  border-radius: var(--radius-block);
  background: var(--well);
}
.md pre code { padding: 0; background: none; }
.md table { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; margin: 12px 0; }
.md th, .md td { padding: 5px 12px; text-align: left; vertical-align: top; box-shadow: inset 0 -1px 0 var(--edge); }
.md th { color: var(--text-2); font-weight: 500; }
.md blockquote { margin: 12px 0; padding: 2px 14px; color: var(--text-2); box-shadow: inset 2px 0 0 var(--edge); }
.md hr { border: 0; height: 1px; background: var(--edge); margin: 24px 0; }
.preview-wrap { max-width: 100%; overflow-x: auto; }
.preview-frame {
  display: block;
  max-width: 100%;
  border: 0;
  border-radius: var(--radius-block);
  background: var(--bg);
  box-shadow: 0 0 0 1px var(--edge);
}
.card-readme { margin-top: 24px; }
.token-table { border-collapse: collapse; width: 100%; }
.token-table th, .token-table td { padding: 6px 10px; text-align: left; vertical-align: top; box-shadow: inset 0 -1px 0 var(--edge); }
.token-table th { color: var(--text-3); font-size: 12px; font-weight: 500; }
.token-swatch-cell { width: 32px; }
.token-swatch {
  display: inline-block;
  width: 22px;
  height: 22px;
  border-radius: var(--radius-control-sm);
  box-shadow: inset 0 0 0 1px var(--edge);
  vertical-align: middle;
}
.token-name {
  border: 0;
  border-radius: var(--radius-control-sm);
  padding: 2px 5px;
  background: var(--well);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12px;
  cursor: pointer;
}
.token-name:hover { background: var(--raised); }
.token-value { font-family: var(--font-mono); font-size: 12px; overflow-wrap: anywhere; }
.token-note { color: var(--text-2); }
.icon-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 10px; }
.icon-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 14px 8px;
  border-radius: var(--radius-block);
  background: var(--surface);
}
.icon-tile {
  display: flex;
  width: 44px;
  height: 44px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-control);
  background: var(--raised);
}
.icon-mask {
  display: block;
  width: 24px;
  height: 24px;
  background: var(--text);
  -webkit-mask: var(--icon) center / contain no-repeat;
  mask: var(--icon) center / contain no-repeat;
}
.icon-name { font-family: var(--font-mono); font-size: 12px; color: var(--text-2); overflow-wrap: anywhere; text-align: center; }
@media (max-width: 760px) {
  body { grid-template-columns: minmax(0, 1fr); }
  .site-nav { position: static; height: auto; padding: 12px 10px 16px; box-shadow: inset 0 -1px 0 var(--edge); }
  .site-main { padding: 20px 16px 48px; }
}
`

function page({ title, prefix, nav, active, body, script = '' }) {
  const link = (href, label, key) => {
    const cls = key === active ? 'site-link active' : 'site-link'
    return `<a class="${cls}" href="${prefix}${href}">${escapeHtml(label)}</a>`
  }
  const groups = new Map()
  for (const item of nav) {
    const list = groups.get(item.group) ?? []
    list.push(item)
    groups.set(item.group, list)
  }
  const navHtml = [...groups.entries()].map(([group, list]) => `
    <div class="site-group">
      <div class="site-group-title">${escapeHtml(group)}</div>
      ${list.map((item) => link(item.href, item.label, item.key)).join('\n      ')}
    </div>`).join('')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="${prefix}tokens.css">
<link rel="stylesheet" href="${prefix}assets/fonts/fonts.css">
<link rel="stylesheet" href="${prefix}site.css">
</head>
<body>
<nav class="site-nav" aria-label="Study pages">
  <a class="site-brand" href="${prefix}index.html">Oversolved Lit</a>
  ${navHtml}
</nav>
<main class="site-main">
${body}
</main>
${script}
</body>
</html>
`
}

function navItems(cards) {
  const groups = new Map()
  groups.set('Cover', [
    { key: 'overview', group: 'Cover', label: 'Overview', href: 'index.html' },
    { key: 'tokens', group: 'Cover', label: 'Tokens', href: 'tokens.html' },
    { key: 'icons', group: 'Cover', label: 'Icons', href: 'icons.html' },
  ])
  for (const card of cards) {
    const group = GROUP_ORDER.includes(card.group) ? card.group : 'More'
    const list = groups.get(group) ?? []
    list.push({
      key: `card:${card.name}`,
      group,
      label: card.name,
      href: `components/${card.name}/index.html`,
    })
    groups.set(group, list)
  }
  const order = [...GROUP_ORDER, 'More']
  return order.flatMap((group) => groups.get(group) ?? [])
}

function main() {
  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(join(OUT, 'components'), { recursive: true })

  const cards = readCards()
  const nav = navItems(cards)
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  const tokensCss = readFileSync(join(ROOT, 'tokens.css'), 'utf8')
  const tokens = parseTokens(tokensCss)
  const byName = new Map(tokens.map((token) => [token.name, token]))
  const iconNames = readdirSync(ICONS).filter((file) => file.endsWith('.svg')).map((file) => file.slice(0, -4)).sort()

  writeFileSync(join(OUT, 'site.css'), SITE_CSS)
  writeFileSync(join(OUT, '.nojekyll'), '')
  cpSync(join(ROOT, 'tokens.css'), join(OUT, 'tokens.css'))
  cpSync(join(COMPONENTS, 'bundle.css'), join(OUT, 'components', 'bundle.css'))
  cpSync(join(ROOT, 'assets'), join(OUT, 'assets'), { recursive: true })

  writeFileSync(join(OUT, 'index.html'), page({
    title: 'Oversolved Lit',
    prefix: '',
    nav,
    active: 'overview',
    body: `<div class="md">${marked.parse(readme)}</div>`,
  }))

  const tokenRows = tokens.map((token) => {
    const color = paintValue(token.value, byName)
    return `<tr>
      <td class="token-swatch-cell">${color ? `<span class="token-swatch" style="background:${escapeHtml(color)}"></span>` : ''}</td>
      <td><button type="button" class="token-name" data-copy="${escapeHtml(token.name)}">${escapeHtml(token.name)}</button></td>
      <td class="token-value">${escapeHtml(token.value)}</td>
      <td class="token-note">${escapeHtml(token.note)}</td>
    </tr>`
  }).join('\n')
  writeFileSync(join(OUT, 'tokens.html'), page({
    title: 'Tokens · Oversolved Lit',
    prefix: '',
    nav,
    active: 'tokens',
    body: `<div class="page-head"><h1>Tokens</h1><p>Every declaration in tokens.css, in file order. Click a name to copy it.</p></div>
<table class="token-table">
  <thead><tr><th></th><th>Token</th><th>Value</th><th>Note</th></tr></thead>
  <tbody>
${tokenRows}
  </tbody>
</table>`,
    script: `<script>
for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', async () => {
    const name = button.dataset.copy
    try { await navigator.clipboard.writeText(name) } catch {}
    const old = button.textContent
    button.textContent = 'copied'
    setTimeout(() => { button.textContent = old }, 900)
  })
}
</script>`,
  }))

  const iconCards = iconNames.map((name) => {
    const url = `assets/Icons/${name}.svg`
    return `<div class="icon-card">
      <span class="icon-tile"><span class="icon-mask" style="--icon: url('${url}')" title="${escapeHtml(name)}"></span></span>
      <span class="icon-name">${escapeHtml(name)}</span>
    </div>`
  }).join('\n')
  writeFileSync(join(OUT, 'icons.html'), page({
    title: 'Icons · Oversolved Lit',
    prefix: '',
    nav,
    active: 'icons',
    body: `<div class="page-head"><h1>Icons</h1><p>The study's optional sample set: ${iconNames.length} icons on the 24px grid, 1.75 stroke, currentColor.</p></div>
<div class="icon-grid">
${iconCards}
</div>`,
  }))

  for (const card of cards) {
    const dir = join(OUT, 'components', card.name)
    mkdirSync(dir, { recursive: true })
    cpSync(join(COMPONENTS, card.name, 'preview.html'), join(dir, 'preview.html'))
    const width = card.width === null ? 'width:100%' : `width:${card.width}px`
    const sub = card.subtitle ? ` · ${card.subtitle}` : ''
    const body = `<div class="page-head">
  <p class="crumb">${escapeHtml(card.group)}${escapeHtml(sub)}</p>
  <h1>${escapeHtml(card.name)}</h1>
</div>
<div class="preview-wrap">
  <iframe class="preview-frame" title="${escapeHtml(card.name)} preview" src="preview.html" style="${width};height:${card.height}px"></iframe>
</div>
${card.readme ? `<div class="md card-readme">${marked.parse(card.readme)}</div>` : ''}`
    writeFileSync(join(dir, 'index.html'), page({
      title: `${card.name} · Oversolved Lit`,
      prefix: '../../',
      nav,
      active: `card:${card.name}`,
      body,
    }))
  }

  console.log(`Built gallery in ${OUT}: ${cards.length} cards, ${tokens.length} tokens, ${iconNames.length} icons`)
}

main()
