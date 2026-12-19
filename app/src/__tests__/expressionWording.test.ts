// The UI words the feature an expression everywhere. The stored kind and
// mutations stay `variable`, so the sweep checks only human-facing source
// under components/ and pages/ for the retired toolbar and dialog wording.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

const SRC = join(__dirname, '..')
const UI_DIRS = [join(SRC, 'components'), join(SRC, 'pages'), join(SRC, 'registry')]

function uiSources(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__') walk(path)
      } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        out.push(path)
      }
    }
  }
  for (const dir of UI_DIRS) walk(dir)
  return out
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

function retiredWording(source: string): string[] {
  const stripped = stripComments(source)
  return [...stripped.matchAll(/\b(?:add|rename)\s+variable\b/gi)]
    .map(match => match[0])
}

describe('expression wording in the UI', () => {
  it('has no Add Variable or Rename Variable wording in components/, pages/ or registry/', () => {
    const found: string[] = []
    for (const path of uiSources()) {
      const name = relative(SRC, path).split(/[\\/]/).join('/')
      const source = readFileSync(path, 'utf8')
      for (const match of retiredWording(source)) found.push(`${name}: ${match}`)
    }
    expect(found).toEqual([])
  })

  it('keeps the sweep alive with a positive control', () => {
    expect(retiredWording("const title = 'Add Variable'")).toEqual(['Add Variable'])
    expect(retiredWording('const title = "add variable"')).toEqual(['add variable'])
    expect(retiredWording('const title = "RENAME VARIABLE"')).toEqual(['RENAME VARIABLE'])
    expect(retiredWording('// Rename Variable is only a comment\nconst x = 1')).toEqual([])
  })
})
