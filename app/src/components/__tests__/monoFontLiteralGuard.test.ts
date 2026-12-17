// Dimension labels, the value dialog and the feature-handle label use the
// shared sans face; mono is only for code-like values. A literal monospace
// family in these component trees bypasses the font tokens and drifts from
// the UI face, so a code-like readout must name var(--font-mono) instead.
//
// Deliberate allowance, not a label:
// - Viewport/IdPickReadout.tsx is the collision-debug readout (a dev panel of
//   ids, layers and buffer state), code-like output that keeps its own mono.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

const COMPONENTS = join(__dirname, '..')
const SCANNED_DIRS = ['Geometry3D', 'Viewport', 'dialogs']
const CODE_LIKE_ALLOW = new Set(['Viewport/IdPickReadout.tsx'])
const MONO_FAMILY = /\bRoboto\s+Mono\b|\bui-monospace\b|\bmonospace\b/i

function componentSources(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__') walk(path)
      } else if ((entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx'))
        || entry.name.endsWith('.css')) {
        out.push(path)
      }
    }
  }
  for (const dir of SCANNED_DIRS) walk(join(COMPONENTS, dir))
  return out
}

/** Comments state the rule; they are not UI, so they cannot pick a face. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

function offenders(): string[] {
  const found: string[] = []
  for (const path of componentSources()) {
    const name = relative(COMPONENTS, path).split(/[\\/]/).join('/')
    if (CODE_LIKE_ALLOW.has(name)) continue
    const source = stripComments(readFileSync(path, 'utf8'))
    for (const match of source.matchAll(new RegExp(MONO_FAMILY.source, 'gi'))) {
      const line = source.slice(0, match.index).split('\n').length
      found.push(`${name}:${line}: ${match[0]}`)
    }
  }
  return found
}

describe('labels use the sans token, not a literal monospace family', () => {
  it('writes no literal monospace family in Geometry3D, Viewport or dialogs', () => {
    expect(offenders()).toEqual([])
  })

  it('the guard catches the literal families it bans', () => {
    expect("fontFamily: 'Roboto Mono', monospace".match(MONO_FAMILY)).not.toBeNull()
    expect('font-family: ui-monospace, SFMono-Regular, monospace;'.match(MONO_FAMILY)).not.toBeNull()
    expect('font-family: var(--font-mono);'.match(MONO_FAMILY)).toBeNull()
  })
})
