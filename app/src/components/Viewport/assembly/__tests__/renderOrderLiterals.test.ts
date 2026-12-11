// One table owns every render order. A literal in a component is how a layer
// drifts: the triad, the dial and the section arrow each used to spell 1000 or
// 1001 at their own call site, and nothing connected them to the highlight and
// body layers they have to out-sort. The table in utils/core/partColors states
// the band and its neighbours; this guard keeps a new overlay from bypassing it.
//
// The scene half of the invariant (every depthTest:false overlay object carries
// a band) lives in DepthTestOverlays.test.tsx; this half catches the literal
// that would silently define a fourth band.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'

const SRC = join(__dirname, '..', '..', '..', '..')
const TABLE = join(SRC, 'utils', 'core', 'partColors.ts')

// `renderOrder={1000}`, `renderOrder: 150`, `renderOrder=1000`: the attribute,
// the prop type default and the object literal in one pattern.
const LITERAL = /renderOrder\s*[=:]\s*\{?\s*-?\d+(?:\.\d+)?/

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    if (entry === '__tests__' || entry === 'node_modules') continue
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path))
    else if (entry.endsWith('.ts') || entry.endsWith('.tsx')) out.push(path)
  }
  return out
}

function offenders(): string[] {
  return sourceFiles(SRC)
    .filter(path => path !== TABLE)
    .flatMap(path => readFileSync(path, 'utf8')
      .split('\n')
      .map((line, i) => ({ line, n: i + 1 }))
      .filter(({ line }) => LITERAL.test(line))
      .map(({ line, n }) => `${path.slice(SRC.length + 1)}:${n}: ${line.trim()}`))
}

describe('render order literals', () => {
  it('names a band from the table everywhere outside it', () => {
    expect(offenders()).toEqual([])
  })

  it('flags a literal attribute and a literal prop, and accepts a band name', () => {
    const scan = (text: string) => text.split('\n').filter(line => LITERAL.test(line))
    expect(scan('<mesh renderOrder={1000}>')).toHaveLength(1)
    expect(scan('  renderOrder: 150,')).toHaveLength(1)
    expect(scan('<Line renderOrder={RENDER_ORDER_GIZMO} />')).toHaveLength(0)
    expect(scan('<mesh renderOrder={layer.renderOrder}>')).toHaveLength(0)
  })
})
