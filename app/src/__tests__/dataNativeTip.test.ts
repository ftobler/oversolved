// @vitest-environment node
/**
 * The styled tooltip serves every titled element. `data-native-tip` is the one
 * way back to the browser's own box, so it must never spread quietly: an
 * opt-out is only read when the line above it says why the control needs the
 * native tip. This scans the app source (tests are fixtures and are exempt).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

const SRC = join(__dirname, '..')
const TOKEN = 'data-native-tip'
// The layer defines the opt-out; it is not an opt-out of itself.
const DEFINITION = join('components', 'shared', 'TooltipLayer.tsx')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(path)
    if (entry.name.includes('.test.')) return []
    return entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') ? [path] : []
  })
}

/** Every `data-native-tip` use whose line above is not a comment, named by file
 *  and line. A line that is itself a comment describes the rule, not breaks it. */
export function uncommentedOptOuts(files: { path: string; text: string }[]): string[] {
  return files.flatMap(({ path, text }) => {
    const lines = text.split('\n')
    const found: string[] = []
    lines.forEach((line, i) => {
      if (!line.includes(TOKEN) || line.trimStart().startsWith('//')) return
      let above = i - 1
      while (above >= 0 && lines[above].trim() === '') above -= 1
      const previous = above >= 0 ? lines[above].trimStart() : ''
      if (previous.startsWith('//') || previous.startsWith('/*') || previous.startsWith('*')) return
      found.push(`${path}:${i + 1}`)
    })
    return found
  })
}

describe('data-native-tip opt-out', () => {
  it('flags an opt-out with no reason above it', () => {
    expect(uncommentedOptOuts([{ path: 'a.tsx', text: '<button data-native-tip title="x" />' }]))
      .toEqual(['a.tsx:1'])
  })

  it('accepts an opt-out with a comment above it', () => {
    expect(uncommentedOptOuts([
      { path: 'a.tsx', text: '// The canvas owns its own hover readout.\n<div data-native-tip />' },
    ])).toEqual([])
  })

  it('finds no silent opt-out in the app source', () => {
    const offenders = sourceFiles(SRC)
      .filter(file => relative(SRC, file) !== DEFINITION)
      .flatMap(file => uncommentedOptOuts([{ path: relative(SRC, file), text: readFileSync(file, 'utf8') }]))
    expect(offenders).toEqual([])
  })
})
