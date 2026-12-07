// The Lit design tokens live once in the app (components/shared/tokens.css),
// copied from the study in design/ui-style-lit. jsdom applies no stylesheet, so
// the sheets are read as text: the app's set must match the study's name for
// name and value, load ahead of every other sheet, and own its names alone. The
// Vite template's token set once used the same names (`--text`, `--bg`,
// `--accent`) with other values; a second definition would silently win or
// lose by load order.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

const SRC = join(__dirname, '..')
const TOKENS_PATH = join(SRC, 'components', 'shared', 'tokens.css')
const APP_TOKENS = readFileSync(TOKENS_PATH, 'utf8')
const STUDY_TOKENS = readFileSync(join(SRC, '..', '..', 'design', 'ui-style-lit', 'tokens.css'), 'utf8')
const MAIN = readFileSync(join(SRC, 'main.tsx'), 'utf8')

// `--name: value;` declarations, comments stripped so a note never reads as one.
// The name must open a declaration, so a BEM modifier in a selector
// (`.btn--text:hover`) is not one.
function declarations(css: string): Map<string, string> {
  const out = new Map<string, string>()
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const m of bare.matchAll(/(?:^|[{;\s])(--[\w-]+)\s*:\s*([^;{}]+);/g)) out.set(m[1], m[2].trim())
  return out
}

function stylesheets(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith('.css')) out.push(path)
    }
  }
  walk(SRC)
  return out
}

describe('design tokens', () => {
  it('carries every study token with the study value', () => {
    // Two empty parses would agree; the study has 92 tokens today.
    expect(declarations(STUDY_TOKENS).size).toBeGreaterThan(80)
    expect(Object.fromEntries(declarations(APP_TOKENS))).toEqual(Object.fromEntries(declarations(STUDY_TOKENS)))
  })

  it('is imported in main.tsx before index.css and every component sheet', () => {
    const tokens = MAIN.indexOf("import '@/components/shared/tokens.css'")
    expect(tokens).toBeGreaterThan(-1)
    expect(tokens).toBeLessThan(MAIN.indexOf("import '@/index.css'"))
    expect(tokens).toBeLessThan(MAIN.indexOf("import App from '@/App'"))
  })

  it('is the only sheet that defines a token name', () => {
    const names = new Set(declarations(APP_TOKENS).keys())
    const clashes: string[] = []
    for (const path of stylesheets()) {
      if (path === TOKENS_PATH) continue
      for (const name of declarations(readFileSync(path, 'utf8')).keys()) {
        if (names.has(name)) clashes.push(`${relative(SRC, path)}: ${name}`)
      }
    }
    expect(clashes).toEqual([])
  })
})
