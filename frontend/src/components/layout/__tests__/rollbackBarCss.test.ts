// jsdom applies no stylesheet, so the rollback bar's look and the drag cue are
// pinned against the stylesheets themselves. Part.css owns the bar, the shared
// row hover rules and the held-row look; Assembly.css owns the only frosted
// hover variant that can mask a row tint.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const PART_CSS = readFileSync(join(__dirname, '../../../pages/Part.css'), 'utf8')
const ASSEMBLY_CSS = readFileSync(join(__dirname, '../../../pages/Assembly.css'), 'utf8')
const BLUE = '#4fc3f7'
const NO_HOVER_GATE = ':where(.features-list:not(.features-list--dragging))'

// The declaration part of one CSS rule: jsdom computes no styles, so the test
// reads that part of the stylesheet instead of asking an element for its look.
function rulePart(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, 'm').exec(css)
  if (match === null) throw new Error(`missing CSS rule: ${selector}`)
  return match[1]
}

function barRules(css: string): string[] {
  const blocks = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...blocks.matchAll(/(?:^|\n)([^{}\n]*\.rollback-bar[^{}\n]*)\{([^}]*)\}/g)]
    .map(m => m[2])
}

// Every rule whose selector names `needle`, as selector and declaration text.
function rulesFor(css: string, needle: string): Array<{ selector: string; body: string }> {
  const blocks = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...blocks.matchAll(/(?:^|\n)([^{}]+)\{([^}]*)\}/g)]
    .filter(m => m[1].includes(needle))
    .map(m => ({ selector: m[1].trim(), body: m[2] }))
}

function allSelectors(css: string): string[] {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|\n)([^{}]+)\{/g)]
    .flatMap(m => m[1].split(',').map(s => s.trim()))
}

describe('rollback bar styling', () => {
  it('draws the wave from currentColor through a tiling mask', () => {
    const base = rulePart(PART_CSS, '.rollback-bar')
    expect(base).toMatch(/mask-image:\s*var\(--tiling-sine\)/)
    expect(base).toMatch(/background-color:\s*currentColor/)
    expect(base).not.toMatch(/(?:^|;)\s*background:\s*var\(--tiling-sine\)/)
  })

  it('turns the wave blue on hover and while grabbed, without a box', () => {
    for (const selector of ['.rollback-bar:hover', '.rollback-bar.dragging']) {
      const part = rulePart(PART_CSS, selector)
      expect(part).toMatch(new RegExp(`color:\\s*${BLUE}\\b`))
      expect(part).not.toMatch(/background(?:-color)?\s*:/)
      expect(part).not.toMatch(/opacity\s*:/)
      expect(part).not.toMatch(/border(?:-[a-z]+)?-color\s*:/)
    }
  })

  it('keeps a disabled bar grey and still, including on hover', () => {
    const disabled = rulePart(PART_CSS, '.rollback-bar[aria-disabled="true"]')
    expect(disabled).toMatch(/cursor:\s*default/)
    const hover = rulePart(PART_CSS, '.rollback-bar[aria-disabled="true"]:hover')
    expect(hover).toMatch(/color:\s*gray/)
  })

  it('never paints a box, fades or borders the bar in either stylesheet', () => {
    for (const css of [PART_CSS, ASSEMBLY_CSS]) {
      for (const part of barRules(css)) {
        expect(part).not.toMatch(/opacity:\s*(?:0\b|0?\.[0-9]+)/)
        expect(part).not.toMatch(/border(?:-[a-z]+)?-color\s*:/)
        for (const bg of part.matchAll(/background(?:-color)?\s*:\s*([^;]+);/g)) {
          expect(bg[1].trim()).toBe('currentColor')
        }
      }
    }
  })

  it('dropped the glass hover box behind the bar', () => {
    expect(PART_CSS).not.toMatch(/\.document-panel\s+\.rollback-bar:hover/)
    expect(ASSEMBLY_CSS).not.toMatch(/rollback-bar/)
  })

  it('holds the dragged row blue and at full strength in either stylesheet', () => {
    // The live preview makes the held row the cue: it moves to its slot and
    // turns the accent blue. A translucent copy left at the old position (the
    // old `.feature-item.dragging` opacity) or a background box would bring the
    // two overlapping looks back. Assembly.css shares the rule, so a tint added
    // there is held to the same look.
    const partRules = rulesFor(PART_CSS, '.feature-item.dragging')
    expect(partRules.length).toBeGreaterThan(0)
    expect(partRules.some(rule => new RegExp(`color:\\s*${BLUE}\\b`).test(rule.body))).toBe(true)
    // Same specificity as the selected/related tints, so source order decides:
    // the held rule must stay after them or a held selected row loses its blue.
    expect(PART_CSS.indexOf('.features-list .feature-item.dragging'))
      .toBeGreaterThan(PART_CSS.indexOf('.feature-item.selected.related'))
    for (const css of [PART_CSS, ASSEMBLY_CSS]) {
      for (const rule of rulesFor(css, '.feature-item.dragging')) {
        expect(rule.body, rule.selector).not.toMatch(/opacity:\s*(?:0\b|0?\.[0-9]+)/)
        expect(rule.body, rule.selector).not.toMatch(/background(?:-color)?\s*:/)
        expect(rule.body, rule.selector).toMatch(/cursor:\s*grabbing/)
        expect(rule.body, rule.selector).toMatch(new RegExp(`color:\\s*${BLUE}\\b`))
      }
    }
  })

  it('leaves the drop marker to the pick chips in either stylesheet', () => {
    // The preview order replaced the feature row's edge line; only the pick
    // chips, whose reorder is a different list, still carry a drop-target class.
    for (const css of [PART_CSS, ASSEMBLY_CSS]) {
      for (const selector of allSelectors(css)) {
        if (!/\.drop-target-(?:top|bottom)\b/.test(selector)) continue
        expect(selector, selector).toContain('.feature-pick-chip-item')
      }
    }
    expect(PART_CSS).toMatch(/\.feature-pick-chip-item\.drop-target-top/)
    expect(PART_CSS).toMatch(/\.feature-pick-chip-item\.drop-target-bottom/)
  })

  it('gates every feature-row hover rule on no active drag', () => {
    const hoverSelectors = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|\n)([^{}]+)\{/g)]
      .flatMap(m => m[1].split(',').map(s => s.trim()))
      .filter(s => s.includes('.feature-item') && s.includes(':hover'))
    for (const css of [PART_CSS, ASSEMBLY_CSS]) {
      const selectors = hoverSelectors(css)
      expect(selectors.length).toBeGreaterThan(0)
      for (const selector of selectors) {
        expect(selector, selector).toContain(NO_HOVER_GATE)
      }
    }
  })
})
