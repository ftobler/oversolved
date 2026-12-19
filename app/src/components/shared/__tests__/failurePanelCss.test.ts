// jsdom applies no stylesheet, so the failure panel's viewport strip is pinned
// against its own sheet: the compact strip floats over the dimmed stage as a
// one-line panel, while the raw textarea stays a multi-line block.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (file: string) =>
  readFileSync(join(__dirname, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const PANEL = read('../FailurePanel.css')

// The declarations of one exact selector, from every rule that names it.
function rule(css: string, selector: string): string {
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter(([, selectors]) => selectors.split(',').some(one => one.trim() === selector))
    .map(([, , body]) => body)
    .join('\n')
}

describe('FailurePanel CSS', () => {
  it('gives the viewport crash strip the floating panel radius', () => {
    const strip = rule(PANEL, '.failure-panel-viewport > .failure-panel-body')
    expect(strip).toMatch(/border-radius:\s*var\(--radius-panel\)/)
  })

  it('keeps the raw textarea as a multi-line block', () => {
    const raw = rule(PANEL, '.failure-raw-text')
    expect(raw).toMatch(/border-radius:\s*var\(--radius-block\)/)
  })
})
