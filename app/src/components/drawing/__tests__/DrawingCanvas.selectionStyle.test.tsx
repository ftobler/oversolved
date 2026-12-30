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
const PENDING = '#9aa0a6'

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

/** jsdom ignores a style element inside an svg, so the injected rules are
    copied to the head before a computed style is read. */
function applyStyle(container: HTMLElement): void {
  const sheet = document.createElement('style')
  sheet.textContent = container.querySelector('style')?.textContent ?? ''
  document.head.append(sheet)
}

afterEach(() => {
  document.head.replaceChildren()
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

  // Selected wins over hovered, hovered wins over the mark, and a selected view
  // alone leaves the mark standing among its orange dimensions.
  describe.each([
    ['error', ERROR],
    ['pending', PENDING],
  ] as const)('of a dimension marked %s', (level, markColour) => {
    it.each([
      ['its mark colour at rest', {}, markColour],
      ['its mark colour while only its view is selected', { selection: ['v1'] }, markColour],
      ['the hover colour while hovered', { hovered: 'd:d1' }, HOVER],
      ['the selection colour while selected', { selection: ['d1'] }, PICK],
      ['the selection colour while selected and hovered', { selection: ['d1'], hovered: 'd:d1' }, PICK],
      ['the selection colour while selected with its view', { selection: ['v1', 'd1'] }, PICK],
      ['the selection colour while hovered in a selected view', { selection: ['v1'], hovered: 'd:d1' }, PICK],
    ])('shows %s', (_name, overrides, colour) => {
      const { container } = renderCanvas({ ...overrides, dimensionMarks: new Map([['d1', level]]) })
      expect(paint(container, 'line[data-pick="d:d1"]')).toEqual({ stroke: colour, fill: null })
      expect(paint(container, 'text[data-pick="d:d1"]')).toEqual({ stroke: null, fill: colour })
    })
  })

  it('keeps a red dimension red while another red one is selected or hovered', () => {
    const groups = [...GROUPS, {
      key: 'dimensions:v2',
      rev: '1',
      svg: '<g data-group="dimensions:v2"><line data-pick="d:d2" fill="none" stroke="currentColor" /></g>',
    }]
    const dimensionMarks = new Map([['d1', 'error'], ['d2', 'error']] as const)
    const selected = renderCanvas({ groups, dimensionMarks, selection: ['d1'] })
    expect(paint(selected.container, 'line[data-pick="d:d1"]').stroke).toBe(PICK)
    expect(paint(selected.container, 'line[data-pick="d:d2"]').stroke).toBe(ERROR)
    selected.unmount()

    const hovered = renderCanvas({ groups, dimensionMarks, hovered: 'd:d1' })
    expect(paint(hovered.container, 'line[data-pick="d:d1"]').stroke).toBe(HOVER)
    expect(paint(hovered.container, 'line[data-pick="d:d2"]').stroke).toBe(ERROR)
  })

  it('shows a lost centre mark in the hover and selection colours', () => {
    const groups = [{
      key: 'dimensions:v1',
      rev: '1',
      svg: '<g data-group="dimensions:v1"><line data-pick="m:m1" fill="none" stroke="currentColor" /></g>',
    }]
    const colourWith = (overrides: Partial<Parameters<typeof DrawingCanvas>[0]>) => {
      const { container, unmount } = renderCanvas({ groups, dimensionMarks: new Map([['m1', 'error']]), ...overrides })
      const { stroke } = paint(container, 'line[data-pick="m:m1"]')
      unmount()
      return stroke
    }
    expect(colourWith({})).toBe(ERROR)
    expect(colourWith({ hovered: 'm:m1' })).toBe(HOVER)
    expect(colourWith({ selection: ['m1'] })).toBe(PICK)
  })

  it('keeps a missing view red while hovered and shows it selected', () => {
    const failedViews = new Set(['v1'])
    // The outline marks a hovered view, so its ink stays red.
    const hovered = renderCanvas({ hovered: 'v:v1', failedViews })
    expect(paint(hovered.container, 'line[data-pick="v:v1"]').stroke).toBe(ERROR)
    expect(paint(hovered.container, 'text[data-pick="v:v1"]').fill).toBe(ERROR)
    hovered.unmount()

    const selected = renderCanvas({ selection: ['v1'], failedViews })
    expect(paint(selected.container, 'line[data-pick="v:v1"]').stroke).toBe(PICK)
    expect(paint(selected.container, 'text[data-pick="v:v1"]').fill).toBe(PICK)
  })

  it('shows a red cut line in the hover and selection colours', () => {
    const groups = [
      {
        key: 'annotations:v1',
        rev: '1',
        svg: '<g data-group="annotations:v1"><line data-pick="cl:v3" fill="none" stroke="currentColor" /><text data-pick="cl:v3" fill="currentColor">A</text></g>',
      },
      {
        key: 'view:v3',
        rev: '1',
        svg: '<g data-group="view:v3"><line data-pick="e:v3:1" fill="none" stroke="currentColor" /></g>',
      },
    ]
    const info: Record<string, DrawingPickInfo> = {
      'cl:v3': { kind: 'view', view: 'v3' },
      'e:v3:1': { kind: 'view', view: 'v3' },
    }
    const coloursWith = (overrides: Partial<Parameters<typeof DrawingCanvas>[0]>) => {
      const { container, unmount } = renderCanvas({
        groups,
        pickInfo: pick => info[pick] ?? null,
        failedViews: new Set(['v3']),
        ...overrides,
      })
      const colours = {
        line: paint(container, 'line[data-pick="cl:v3"]').stroke,
        letter: paint(container, 'text[data-pick="cl:v3"]').fill,
        view: paint(container, 'line[data-pick="e:v3:1"]').stroke,
      }
      unmount()
      return colours
    }
    expect(coloursWith({})).toEqual({ line: ERROR, letter: ERROR, view: ERROR })
    expect(coloursWith({ selection: ['v1'] })).toEqual({ line: ERROR, letter: ERROR, view: ERROR })
    expect(coloursWith({ hovered: 'cl:v3' })).toEqual({ line: HOVER, letter: HOVER, view: ERROR })
    // Pointing at the section lights its cut line too; the failed section's own
    // ink stays red either way.
    expect(coloursWith({ hovered: 'e:v3:1' })).toEqual({ line: HOVER, letter: HOVER, view: ERROR })
    expect(coloursWith({ selection: ['v3'] })).toEqual({ line: PICK, letter: PICK, view: PICK })
    expect(coloursWith({ selection: ['v3'], hovered: 'cl:v3' })).toEqual({ line: PICK, letter: PICK, view: PICK })
  })

  it('lights and selects a detail, its circle, its label and its title as one', () => {
    const groups = [
      {
        key: 'annotations:v1',
        rev: '1',
        svg: '<g data-group="annotations:v1"><circle data-pick="dc:v4" fill="none" stroke="currentColor" /><text data-pick="dl:v4" fill="currentColor">A</text></g>',
      },
      {
        key: 'annotations:v4',
        rev: '1',
        svg: '<g data-group="annotations:v4"><text data-pick="vl:v4" fill="currentColor">A (5:1)</text></g>',
      },
      {
        key: 'view:v4',
        rev: '1',
        svg: '<g data-group="view:v4"><line data-pick="e:v4:1" fill="none" stroke="currentColor" /></g>',
      },
    ]
    const info: Record<string, DrawingPickInfo> = {
      'dc:v4': { kind: 'detail_circle', view: 'v4' },
      'dl:v4': { kind: 'detail_label', view: 'v4' },
      'vl:v4': { kind: 'view_label', view: 'v4' },
      'e:v4:1': { kind: 'edge', view: 'v4' },
    }
    const coloursWith = (overrides: Partial<Parameters<typeof DrawingCanvas>[0]>) => {
      const { container, unmount } = renderCanvas({ groups, pickInfo: pick => info[pick] ?? null, ...overrides })
      const colours = {
        circle: paint(container, '[data-pick="dc:v4"]').stroke,
        label: paint(container, '[data-pick="dl:v4"]').fill,
        title: paint(container, '[data-pick="vl:v4"]').fill,
        view: paint(container, '[data-pick="e:v4:1"]').stroke,
      }
      unmount()
      return colours
    }
    const all = (colour: string) => ({ circle: colour, label: colour, title: colour, view: colour })
    expect(coloursWith({ hovered: 'dc:v4' })).toEqual(all(HOVER))
    expect(coloursWith({ hovered: 'dl:v4' })).toEqual(all(HOVER))
    // In the detail only the element under the pointer lights, with both marks.
    expect(coloursWith({ hovered: 'e:v4:1' })).toEqual({ ...all(HOVER), title: null })
    expect(coloursWith({ hovered: 'vl:v4' })).toEqual({ ...all(HOVER), view: null })
    expect(coloursWith({ selection: ['v4'] })).toEqual(all(PICK))
    // The marks lie in the parent, but are not the parent's.
    expect(coloursWith({ selection: ['v1'] })).toEqual({ circle: null, label: null, title: null, view: null })
  })

  it('lights and selects a section, its cut line, its labels and its title as one', () => {
    const groups = [
      {
        key: 'annotations:v1',
        rev: '1',
        svg: '<g data-group="annotations:v1"><line data-pick="cl:v3" fill="none" stroke="currentColor" /><text data-pick="sl:v3:start" fill="currentColor">A&apos;</text><text data-pick="sl:v3:end" fill="currentColor">A</text></g>',
      },
      {
        key: 'annotations:v3',
        rev: '1',
        svg: '<g data-group="annotations:v3"><text data-pick="vl:v3" fill="currentColor">A-A&apos;</text></g>',
      },
      {
        key: 'view:v3',
        rev: '1',
        svg: '<g data-group="view:v3"><line data-pick="e:v3:1" fill="none" stroke="currentColor" /></g>',
      },
    ]
    const info: Record<string, DrawingPickInfo> = {
      'cl:v3': { kind: 'section_line', view: 'v3' },
      'sl:v3:start': { kind: 'section_label', view: 'v3', end: 'start' },
      'sl:v3:end': { kind: 'section_label', view: 'v3', end: 'end' },
      'vl:v3': { kind: 'view_label', view: 'v3' },
      'e:v3:1': { kind: 'edge', view: 'v3' },
    }
    const coloursWith = (overrides: Partial<Parameters<typeof DrawingCanvas>[0]>) => {
      const { container, unmount } = renderCanvas({ groups, pickInfo: pick => info[pick] ?? null, ...overrides })
      const colours = {
        line: paint(container, '[data-pick="cl:v3"]').stroke,
        start: paint(container, '[data-pick="sl:v3:start"]').fill,
        end: paint(container, '[data-pick="sl:v3:end"]').fill,
        title: paint(container, '[data-pick="vl:v3"]').fill,
        view: paint(container, '[data-pick="e:v3:1"]').stroke,
      }
      unmount()
      return colours
    }
    const all = (colour: string) => ({ line: colour, start: colour, end: colour, title: colour, view: colour })
    expect(coloursWith({ hovered: 'cl:v3' })).toEqual(all(HOVER))
    expect(coloursWith({ hovered: 'sl:v3:start' })).toEqual(all(HOVER))
    expect(coloursWith({ hovered: 'sl:v3:end' })).toEqual(all(HOVER))
    expect(coloursWith({ hovered: 'vl:v3' })).toEqual({ ...all(HOVER), view: null })
    expect(coloursWith({ selection: ['v3'] })).toEqual(all(PICK))
    // In the section only the element under the pointer lights, with both marks.
    expect(coloursWith({ hovered: 'e:v3:1' })).toEqual({ ...all(HOVER), title: null })
    // The marks lie in the parent, but are not the parent's.
    expect(coloursWith({ selection: ['v1'] })).toEqual({ line: null, start: null, end: null, title: null, view: null })
  })

  it('keeps the labels red with a lost cut line until they are hovered', () => {
    const groups = [{
      key: 'annotations:v1',
      rev: '1',
      svg: '<g data-group="annotations:v1"><line data-pick="cl:v3" fill="none" stroke="currentColor" /><text data-pick="sl:v3:start" fill="currentColor">A&apos;</text></g>',
    }]
    const info: Record<string, DrawingPickInfo> = {
      'cl:v3': { kind: 'section_line', view: 'v3' },
      'sl:v3:start': { kind: 'section_label', view: 'v3', end: 'start' },
    }
    for (const hovered of [null, 'sl:v3:start']) {
      const { container, unmount } = renderCanvas({
        groups,
        failedViews: new Set(['v3']),
        hovered,
        pickInfo: pick => info[pick] ?? null,
      })
      const colour = paint(container, '[data-pick="sl:v3:start"]').fill
      expect(colour).toBe(hovered === null ? ERROR : HOVER)
      unmount()
    }
  })

  it('hides the cut line and its labels while the line drags', () => {
    const groups = [{
      key: 'annotations:v1',
      rev: '1',
      svg: '<g data-group="annotations:v1"><line data-pick="cl:v3" fill="none" stroke="currentColor" /><text data-pick="sl:v3:start" fill="currentColor">A&apos;</text><text data-pick="sl:v3:end" fill="currentColor">A</text></g>',
    }]
    const { container } = renderCanvas({
      groups,
      sectionOverlay: { replaces: 'v3' },
      pickInfo: () => null,
    })
    const css = container.querySelector('style')?.textContent ?? ''
    expect(css).toContain('[data-pick="cl:v3"]')
    expect(css).toContain('[data-pick="sl:v3:start"]')
    expect(css).toContain('[data-pick="sl:v3:end"]')
    expect(css).toMatch(/\[data-pick="cl:v3"\][^{]*\{ visibility: hidden; \}/)
  })

  it('lets a tool click through both texts, but keeps a title where a view is picked', () => {
    const aside = (mark: string, overrides: Partial<Parameters<typeof DrawingCanvas>[0]>) =>
      renderStyle(overrides).includes(`.drawing-visible [data-pick^="${mark}:"] { pointer-events: none !important; }`)
    const onAnchorPick = () => {}
    for (const mark of ['cl', 'sl', 'dc', 'dl', 'lc', 'vl']) {
      expect(aside(mark, {}), mark).toBe(false)
      expect(aside(mark, { onAnchorPick }), mark).toBe(true)
      expect(aside(mark, { onAnchorPick, picksViews: true }), mark).toBe(mark !== 'vl')
    }
  })

  describe('of section hatching', () => {
    const section = (id: string) => ({
      key: `view:${id}`,
      rev: '1',
      svg: [
        `<g data-group="view:${id}">`,
        `<line class="visible" data-pick="e:${id}:1" fill="none" stroke="currentColor" stroke-width="0.5" />`,
        '<line class="hatch" fill="none" stroke="currentColor" stroke-width="0.25" />',
        '</g>',
      ].join(''),
    })
    const groups = [
      {
        key: 'annotations:v1',
        rev: '1',
        svg: '<g data-group="annotations:v1"><line class="center" data-pick="cl:v3" fill="none" stroke="currentColor" /></g>',
      },
      section('v3'),
      section('v4'),
    ]
    const info: Record<string, DrawingPickInfo> = {
      'cl:v3': { kind: 'view', view: 'v3' },
      'e:v3:1': { kind: 'view', view: 'v3' },
    }
    const renderSections = (overrides: Partial<Parameters<typeof DrawingCanvas>[0]>) =>
      renderCanvas({ groups, pickInfo: pick => info[pick] ?? null, ...overrides })
    const failedViews = new Set(['v3'])

    it.each([
      ['plain at rest', {}, null],
      ['orange while its section is selected', { selection: ['v3'] }, PICK],
      ['red while its section failed', { failedViews }, ERROR],
      ['blue while its cut line is hovered', { hovered: 'cl:v3' }, HOVER],
      ['plain while one edge of the section is hovered', { hovered: 'e:v3:1' }, null],
      ['orange while selected and hovered', { selection: ['v3'], hovered: 'cl:v3' }, PICK],
      ['orange while selected and failed', { selection: ['v3'], failedViews }, PICK],
      // The section's own ink stays red under a hovered cut line.
      ['red while failed and hovered', { hovered: 'cl:v3', failedViews }, ERROR],
    ])('is %s', (_name, overrides, colour) => {
      const { container } = renderSections(overrides)
      expect(paint(container, '[data-group="view:v3"] .hatch')).toEqual({ stroke: colour, fill: null })
      expect(paint(container, '[data-group="view:v4"] .hatch')).toEqual({ stroke: null, fill: null })
      const css = container.querySelector('style')?.textContent ?? ''
      if (visibleRules(css).length > 0) expectColourOnly(css)
    })

    it('takes no pointer events in the hit copy, where the edges still do', () => {
      const { container } = renderSections({ selection: ['v3'] })
      const hit = container.querySelector('.drawing-hit')!
      applyStyle(container)
      const events = (target: string) => getComputedStyle(hit.querySelector(target)!).pointerEvents
      expect(events('.hatch')).toBe('none')
      expect(events('[data-pick="e:v3:1"]')).toBe('stroke')
    })
  })

  // A second copy of the ink on top would cover every colour given below it.
  // Opacity hides it whole and, unlike visibility, leaves the hit test alone.
  it('shows nothing of the hit copy and keeps its hit areas', () => {
    const groups = [{
      key: 'sheet:s1',
      rev: '1',
      svg: [
        '<g data-group="sheet:s1">',
        '<line class="frame" fill="none" stroke="currentColor" />',
        '<path class="title" data-pick="t:s1:title" d="M 0 0 L 9 0 L 9 9 Z" fill="none" stroke="currentColor" stroke-width="0" pointer-events="all" />',
        '<text class="text" data-pick="n:n1" fill="currentColor">A</text>',
        '</g>',
      ].join(''),
    }]
    const { container } = renderCanvas({ groups })
    applyStyle(container)
    const hit = container.querySelector('.drawing-hit')!
    expect(getComputedStyle(hit).opacity).toBe('0')
    expect(getComputedStyle(hit).visibility).toBe('visible')
    const events = (pick: string) => getComputedStyle(hit.querySelector(`[data-pick="${pick}"]`)!).pointerEvents
    expect(events('t:s1:title')).toBe('all')
    expect(events('n:n1')).toBe('stroke')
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

  it('draws a local cut border at a constant screen width, dashed while dim', () => {
    expect(DRAWING_CSS).toMatch(/\.drawing-cut-border \.thin \{[^}]*stroke-width: 1\.25px;[^}]*vector-effect: non-scaling-stroke;/)
    expect(DRAWING_CSS).toMatch(/\.drawing-section-overlay\.hover \{\s*color: var\(--hover-ink\);/)
    expect(DRAWING_CSS).toMatch(/\.drawing-section-overlay\.dim \{\s*color: var\(--text-3\);/)
    expect(DRAWING_CSS).toMatch(/\.drawing-cut-border\.dashed \.thin \{\s*stroke-dasharray: 4 3;/)
  })

  it('keeps missing-view and dimension-mark overlays colour-only', () => {
    const css = renderStyle({
      // Neither marked feature: a selected one has no red rule to check.
      selection: ['v2'],
      failedViews: new Set(['v1']),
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
