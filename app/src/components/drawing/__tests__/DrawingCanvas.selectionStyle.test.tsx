// @vitest-environment jsdom
//
// Selection, hover and error marks recolour drawing ink only. Stroke
// width, dash pattern, text weight and text outline stay exactly as the plain
// render writes them, so the injected style is checked as rule text.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import type { DrawingPickInfo } from '@/drawing/engine'
import { DrawingCanvas } from '@/components/drawing/DrawingCanvas'

const TOKENS = readFileSync(join(__dirname, '../../shared/tokens.css'), 'utf8')
const DRAWING_CSS = readFileSync(join(__dirname, '../../../pages/Drawing.css'), 'utf8')

const RECT = {
  left: 0,
  top: 0,
  width: 800,
  height: 600,
  right: 800,
  bottom: 600,
  x: 0,
  y: 0,
  toJSON: () => ({}),
} as DOMRect

const PAPER: [number, number] = [420, 297]

const GROUPS = [
  {
    key: 'view:v1',
    rev: '1',
    svg: [
      '<g data-group="view:v1" transform="matrix(1 0 0 -1 0 297)">',
      '<line data-pick="v:v1" x1="10" y1="20" x2="80" y2="20" fill="none" stroke="currentColor" stroke-width="0.25" stroke-dasharray="3 0.75" />',
      '<line data-pick="v:v1" x1="10" y1="30" x2="80" y2="30" fill="none" stroke="currentColor" stroke-width="0.5" />',
      '<path data-pick="v:v1" d="M 10 40 L 20 40 L 15 45 Z" fill="none" stroke="currentColor" stroke-width="0.5" />',
      '<text data-pick="v:v1" fill="currentColor">40</text>',
      '</g>',
    ].join(''),
  },
  {
    key: 'dimensions:v1',
    rev: '1',
    svg: [
      '<g data-group="dimensions:v1" transform="matrix(1 0 0 -1 0 297)">',
      '<line data-pick="d:d1" x1="10" y1="50" x2="80" y2="50" fill="none" stroke="currentColor" stroke-width="0.25" />',
      '<text data-pick="d:d1" fill="currentColor">40</text>',
      '</g>',
    ].join(''),
  },
]

const PICK_INFO: Record<string, DrawingPickInfo> = {
  'v:v1': { kind: 'view', view: 'v1' },
  'd:d1': { kind: 'dimension', feature: 'd1', view: 'v1' },
}

interface CssRule {
  selectors: string[]
  body: string
}

function parseRules(css: string): CssRule[] {
  const rules: CssRule[] = []
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    rules.push({
      selectors: match[1]!.split(',').map(selector => selector.trim()).filter(Boolean),
      body: match[2]!.trim(),
    })
  }
  return rules
}

// The hit copy is a transparent screen-pixel pick target, not drawing ink.
function visibleRules(css: string): CssRule[] {
  return parseRules(css).filter(rule => !rule.selectors.some(selector => selector.includes('.drawing-hit')))
}

// Shape properties any selection, hover or mark rule must leave untouched.
const SHAPE_PROPERTY = /\b(?:stroke-width|stroke-dasharray|stroke-dashoffset|stroke-linecap|stroke-linejoin|vector-effect|font-weight|font-style|font-size|font-family)\s*:/

function expectColourOnly(css: string): void {
  const rules = visibleRules(css)
  expect(rules.length).toBeGreaterThan(0)
  for (const rule of rules) {
    const label = rule.selectors.join(', ')
    expect(rule.body, label).not.toMatch(SHAPE_PROPERTY)
    // A stroke is only recoloured where the element already has one, so text
    // with no stroke attribute cannot be outlined.
    if (/(?:^|;)\s*stroke\s*:/.test(rule.body)) {
      for (const selector of rule.selectors) {
        expect(selector, selector).toContain('[stroke]')
      }
    }
    // A fill is only recoloured where it is ink; fill="none" keeps its none.
    if (/(?:^|;)\s*fill\s*:/.test(rule.body)) {
      for (const selector of rule.selectors) {
        expect(selector, selector).toContain('[fill="currentColor"]')
      }
    }
  }
}

const HOVER = 'var(--hover-ink)'
const PICK = 'var(--pick)'
const ERROR = '#ff6b61'

// Classes and attribute tests weigh the same, and the rules use nothing else.
function specificity(selector: string): number {
  return selector.match(/\.[a-z]|\[/g)?.length ?? 0
}

/** The colour the injected rules leave on an element, null where they leave
    the ink alone. Every colour rule is `!important`, so the higher specificity
    wins and the later rule breaks a tie. */
function paint(container: HTMLElement, target: string): { stroke: string | null; fill: string | null } {
  const element = container.querySelector(`.drawing-visible ${target}`)
  expect(element, target).not.toBeNull()
  const won = { stroke: { weight: -1, colour: null as string | null }, fill: { weight: -1, colour: null as string | null } }
  for (const rule of visibleRules(container.querySelector('style')?.textContent ?? '')) {
    const declaration = /^(stroke|fill):\s*(.+?) !important;$/.exec(rule.body)
    if (!declaration) continue
    const property = declaration[1] as 'stroke' | 'fill'
    for (const selector of rule.selectors) {
      const weight = specificity(selector)
      if (weight < won[property].weight || !element!.matches(selector)) continue
      won[property] = { weight, colour: declaration[2]! }
    }
  }
  return { stroke: won.stroke.colour, fill: won.fill.colour }
}

function renderCanvas(overrides: Partial<Parameters<typeof DrawingCanvas>[0]> = {}) {
  return render(
    <DrawingCanvas
      groups={GROUPS}
      paper={PAPER}
      hovered={null}
      selection={[]}
      pickInfo={pick => PICK_INFO[pick] ?? null}
      viewAt={() => null}
      onHover={() => {}}
      onPick={() => {}}
      {...overrides}
    />,
  )
}

function renderStyle(overrides: Partial<Parameters<typeof DrawingCanvas>[0]> = {}): string {
  return renderCanvas(overrides).container.querySelector('style')?.textContent ?? ''
}

beforeEach(() => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => RECT)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('drawing canvas selection style', () => {
  it('changes only the hue of a selected or hovered group', () => {
    const css = renderStyle({ selection: ['v1'], hovered: 'v:v1' })
    expectColourOnly(css)

    const rules = visibleRules(css)
    const strokeRule = rules.find(rule => /(?:^|;)\s*stroke\s*:\s*var\(--pick\)/.test(rule.body))
    const fillRule = rules.find(rule => /(?:^|;)\s*fill\s*:\s*var\(--pick\)/.test(rule.body))
    expect(strokeRule).toBeDefined()
    expect(fillRule).toBeDefined()
    expect(strokeRule!.selectors.length).toBeGreaterThan(0)
    expect(fillRule!.selectors.every(selector => selector.endsWith('[fill="currentColor"]'))).toBe(true)
    expect(rules.some(rule => rule.body.includes('stroke-width'))).toBe(false)
    expect(rules.some(rule => rule.body.includes('vector-effect'))).toBe(false)
    expect(rules.some(rule => rule.body.includes('font-weight'))).toBe(false)
    expect(css).toContain('var(--hover-ink)')
    expect(css).not.toContain('filter')
  })

  it('lights a hovered dimension by its own pick, not its view', () => {
    const css = renderStyle({ hovered: 'd:d1' })
    expectColourOnly(css)
    const lit = visibleRules(css).filter(rule => rule.body.includes('--hover-ink'))
    expect(lit).toEqual([
      {
        selectors: ['.drawing-visible [data-pick="d:d1"][stroke]:not([stroke="none"])'],
        body: 'stroke: var(--hover-ink) !important;',
      },
      {
        selectors: ['.drawing-visible [data-pick="d:d1"][fill="currentColor"]'],
        body: 'fill: var(--hover-ink) !important;',
      },
    ])
  })

  it('paints the hover colour on strokes and ink fills of the hovered pick only', () => {
    const { container } = renderCanvas({ hovered: 'd:d1' })
    expect(paint(container, 'line[data-pick="d:d1"]')).toEqual({ stroke: HOVER, fill: null })
    // Text without a stroke is never outlined.
    expect(paint(container, 'text[data-pick="d:d1"]')).toEqual({ stroke: null, fill: HOVER })
    expect(paint(container, 'line[data-pick="v:v1"]')).toEqual({ stroke: null, fill: null })
    expect(paint(container, 'text[data-pick="v:v1"]')).toEqual({ stroke: null, fill: null })
  })

  it.each([
    ['selected itself', { selection: ['d1'] }],
    ['in a selected view', { selection: ['v1'] }],
    ['armed by a tool', { armedPicks: ['d:d1'] }],
  ])('keeps a hovered element orange while it is %s', (_name, overrides) => {
    const { container } = renderCanvas({ hovered: 'd:d1', ...overrides })
    expect(paint(container, 'line[data-pick="d:d1"]').stroke).toBe(PICK)
    expect(paint(container, 'text[data-pick="d:d1"]').fill).toBe(PICK)
  })

  it('keeps error marks and missing views red while hovered', () => {
    const marked = renderCanvas({ hovered: 'd:d1', dimensionMarks: new Map([['d1', 'error']]) })
    expect(paint(marked.container, 'line[data-pick="d:d1"]').stroke).toBe(ERROR)
    expect(paint(marked.container, 'text[data-pick="d:d1"]').fill).toBe(ERROR)
    marked.unmount()

    const missing = renderCanvas({ hovered: 'v:v1', missingViews: new Set(['v1']) })
    expect(paint(missing.container, 'line[data-pick="v:v1"]').stroke).toBe(ERROR)
    expect(paint(missing.container, 'text[data-pick="v:v1"]').fill).toBe(ERROR)
  })

  it('keeps an error mark red while it is selected and hovered', () => {
    const { container } = renderCanvas({ hovered: 'd:d1', selection: ['v1', 'd1'], dimensionMarks: new Map([['d1', 'error']]) })
    expect(paint(container, 'line[data-pick="d:d1"]').stroke).toBe(ERROR)
    expect(paint(container, 'text[data-pick="d:d1"]').fill).toBe(ERROR)
  })

  it('keeps a pending dimension grey while hovered', () => {
    const { container } = renderCanvas({ hovered: 'd:d1', dimensionMarks: new Map([['d1', 'pending']]) })
    expect(paint(container, 'line[data-pick="d:d1"]').stroke).toBe('#9aa0a6')
  })

  // Nothing but the rule order keeps these orange: a direct pick selector
  // weighs exactly what the hover's does.
  it.each([
    ['title cell', 't:s1:title', 's1'],
    ['note', 'n:n1', 'n1'],
    ['centre mark', 'm:m1', 'm1'],
  ])('lights a hovered %s and keeps it orange once selected', (_name, pick, feature) => {
    const groups = [{
      key: 'loose',
      rev: '1',
      svg: `<g data-group="loose"><line data-pick="${pick}" fill="none" stroke="currentColor" /><text data-pick="${pick}" fill="currentColor">A</text></g>`,
    }]
    const hovered = renderCanvas({ groups, hovered: pick })
    expect(paint(hovered.container, `line[data-pick="${pick}"]`).stroke).toBe(HOVER)
    expect(paint(hovered.container, `text[data-pick="${pick}"]`).fill).toBe(HOVER)
    hovered.unmount()

    const selected = renderCanvas({ groups, hovered: pick, selection: [feature] })
    expect(paint(selected.container, `line[data-pick="${pick}"]`).stroke).toBe(PICK)
    expect(paint(selected.container, `text[data-pick="${pick}"]`).fill).toBe(PICK)
  })

  it('declares the hover ink token, apart from the selection orange', () => {
    const value = (name: string) => new RegExp(`--${name}:\\s*(#[0-9a-f]{6});`).exec(TOKENS)?.[1]
    expect(value('hover-ink')).toBeDefined()
    expect(value('hover-ink')).not.toBe(value('pick'))
  })

  it('draws the point-anchor dot in the hover ink', () => {
    expect(DRAWING_CSS).toMatch(/\.drawing-anchor-dot \{\s*fill: var\(--hover-ink\);\s*\}/)
  })

  it('keeps missing-view and dimension-mark overlays colour-only', () => {
    const css = renderStyle({
      selection: ['v1', 'd1'],
      missingViews: new Set(['v1']),
      dimensionMarks: new Map([['d1', 'error']]),
    })
    expectColourOnly(css)

    const rules = visibleRules(css)
    const errorRules = rules.filter(rule => rule.body.includes('#ff6b61 !important'))
    expect(errorRules.some(rule => /stroke\s*:\s*#ff6b61/.test(rule.body))).toBe(true)
    expect(errorRules.some(rule => /fill\s*:\s*#ff6b61/.test(rule.body))).toBe(true)
  })

  it('keeps pending dimension marks colour-only', () => {
    const css = renderStyle({ dimensionMarks: new Map([['d1', 'pending']]) })
    expectColourOnly(css)
    expect(css).toContain('stroke: #9aa0a6 !important')
    expect(css).toContain('fill: #9aa0a6 !important')
  })

  it('colours a lost centre mark like a lost dimension', () => {
    const css = renderStyle({ dimensionMarks: new Map([['m1', 'error']]) })
    const red = visibleRules(css).filter(rule => rule.body.includes('#ff6b61 !important'))
    expect(red.some(rule => rule.selectors.some(selector => selector.includes('"m:m1"')))).toBe(true)
  })
})
