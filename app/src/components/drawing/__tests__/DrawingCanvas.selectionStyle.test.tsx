// @vitest-environment jsdom
//
// Selection, hover and error marks recolour drawing ink only. Stroke
// width, dash pattern, text weight and text outline stay exactly as the plain
// render writes them, so the injected style is checked as rule text.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import type { DrawingPickInfo } from '@/drawing/engine'
import { DrawingCanvas } from '@/components/drawing/DrawingCanvas'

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

function renderStyle(overrides: Partial<Parameters<typeof DrawingCanvas>[0]> = {}): string {
  const { container } = render(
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
  return container.querySelector('style')?.textContent ?? ''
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
    expect(css).toContain('filter: brightness(1.5) !important')
  })

  it('lights a hovered dimension by its own pick, not its view', () => {
    const css = renderStyle({ hovered: 'd:d1' })
    const lit = visibleRules(css).filter(rule => rule.body.includes('brightness'))
    expect(lit.map(rule => rule.selectors)).toEqual([['.drawing-visible [data-pick="d:d1"]']])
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
    const missingFilter = rules.find(rule => rule.body.includes('filter: none !important'))
    expect(missingFilter).toBeDefined()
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
