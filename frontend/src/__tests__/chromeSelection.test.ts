// @vitest-environment node
// The editor chrome is not a document: a drag that starts on the header, the
// tool band, a floating card or a menu must not paint the browser's selection
// tint across its icons and labels. One stylesheet owns both sides of the
// rule, the chrome roots and the places text is still copied from, so the next
// gesture guard (a touch long press' callout) extends the same two lists.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(__dirname, '..')
const SHEET = 'styles/chromeSelection.css'
const CSS = readFileSync(join(SRC, SHEET), 'utf8')

// Where a press is a gesture: the app bar, the editor shell of each page and
// the one command menu. `.tile-menu` is the current name of the context menu.
const CHROME_ROOTS = ['.app-header', '.doc-container', '.drawing-workspace', '.tile-menu']

// What a person copies out of the chrome. The status and error classes are the
// ones rendered inside it; the value dialog's own error stays where it is
// styled.
const TEXT_EXCEPTIONS = [
  '.error-banner-box',
  '.status-message',
  '.status',
  '.feature-status-panel',
  '.assembly-load-failed',
  '.assembly-verdict-message',
  '.mate-param-error',
  '.drawing-status-panel',
  '.editor-error-boundary',
  '.bug-report-error',
  '.bug-report-warning',
  '.measurement-display',
  '.debug-drawer',
  '.raw-document-dialog',
]

// Elements, not classes: the field rules already make these editable, and the
// inherited `user-select` must not turn a focused field non-selectable.
const TEXT_TAGS = ['input', 'textarea']

// Every rule as its selector list and declarations. The sheet is flat by
// design; an `@media` block would nest and is not expected here.
function rules(css: string): Array<{ selectors: string[]; body: string }> {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(match => ({
    selectors: match[1].split(',').map(selector => selector.trim()).filter(Boolean),
    body: match[2],
  }))
}

const SHEET_RULES = rules(CSS)

function declarations(selector: string): string {
  return SHEET_RULES
    .filter(rule => rule.selectors.includes(selector))
    .map(rule => rule.body)
    .join('\n')
}

const NONE = /(?:^|[;\s])user-select:\s*none\s*(?:;|$)/
const TEXT = /(?:^|[;\s])user-select:\s*text\s*(?:;|$)/

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== '__tests__' && entry.name !== 'node_modules') sourceFiles(path, out)
    } else if (/\.tsx?$/.test(entry.name)) {
      out.push(path)
    }
  }
  return out
}

const SOURCES = sourceFiles(SRC).map(path => ({ path, text: readFileSync(path, 'utf8') }))

// A class is carried by an element only if its name appears inside a quoted
// class string in a component or module, so a renamed or invented selector
// fails here instead of silently matching nothing.
function carried(className: string): boolean {
  const name = className.slice(1)
  const token = new RegExp(`['"\`](?:[^'"\`]*\\s)?${name}(?=[\\s'"\`$])`)
  return SOURCES.some(({ text }) => token.test(text))
}

describe('chrome text selection', () => {
  it('is imported once, after the global sheet', () => {
    const main = readFileSync(join(SRC, 'main.tsx'), 'utf8')
    const indexAt = main.indexOf("import '@/index.css'")
    const sheetAt = main.indexOf(`import '@/${SHEET}'`)
    expect(indexAt, 'index.css import in main.tsx').toBeGreaterThan(-1)
    expect(sheetAt, `${SHEET} import in main.tsx`).toBeGreaterThan(indexAt)
    expect(main.lastIndexOf(`import '@/${SHEET}'`)).toBe(sheetAt)
  })

  it.each(CHROME_ROOTS)('turns selection off on %s', (selector) => {
    expect(declarations(selector), `${selector} declarations`).toMatch(NONE)
    expect(declarations(selector), `${selector} must not opt back in`).not.toMatch(TEXT)
  })

  it.each([...TEXT_EXCEPTIONS, ...TEXT_TAGS])('gives selection back to %s', (selector) => {
    expect(declarations(selector), `${selector} declarations`).toMatch(TEXT)
    expect(declarations(selector), `${selector} must not be turned off`).not.toMatch(NONE)
  })

  it('names only classes an element actually carries', () => {
    // Controls: the scan reaches the component tree and sees a class the sheet
    // relies on, and a name nothing carries is reported missing.
    expect(carried('.app-header')).toBe(true)
    expect(carried('.no-element-carries-this-class')).toBe(false)

    const offenders = [...CHROME_ROOTS, ...TEXT_EXCEPTIONS].filter(selector => !carried(selector))
    expect(offenders).toEqual([])
  })

  it('keeps each list in one rule', () => {
    // The chrome roots are declared together, so a second touch guard (the
    // callout) is one edit per list rather than a hunt through the pages.
    expect(SHEET_RULES.filter(rule => rule.selectors.some(s => CHROME_ROOTS.includes(s)))).toHaveLength(1)
    expect(SHEET_RULES.filter(rule => rule.selectors.some(s => TEXT_EXCEPTIONS.includes(s)))).toHaveLength(1)
  })
})
