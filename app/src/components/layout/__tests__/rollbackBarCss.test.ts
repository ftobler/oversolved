// jsdom applies no stylesheet, so the rollback bar's look and the drag cue are
// pinned against the stylesheets themselves. Part.css owns the bar, the shared
// row hover rules and the held-row look; Assembly.css owns the only frosted
// hover variant that can mask a row tint.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const PART_CSS = readFileSync(join(__dirname, '../../../pages/Part.css'), 'utf8')
const ASSEMBLY_CSS = readFileSync(join(__dirname, '../../../pages/Assembly.css'), 'utf8')
const PICK_CHIP_CSS = readFileSync(join(__dirname, '../../sketch/PickChip.css'), 'utf8')
// The held row's cue colour and the bar's lit colour, both token sheet roles.
const BLUE = 'var\\(--accent\\)'
const LIT = 'var\\(--text\\)'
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

  it('spans the card edge to edge through the list inset', () => {
    // User, 2026-12-05: the bar cuts the history in two, so it reads as a line
    // across the panel rather than as one more row.
    expect(rulePart(PART_CSS, '.rollback-bar')).toMatch(/margin:\s*5px calc\(-1 \* var\(--space-2\)\)/)
  })

  it('brightens the text-3 wave on hover and while grabbed, without a box', () => {
    expect(rulePart(PART_CSS, '.rollback-bar')).toMatch(/color:\s*var\(--text-3\)/)
    for (const selector of ['.rollback-bar:hover', '.rollback-bar.dragging']) {
      const part = rulePart(PART_CSS, selector)
      expect(part).toMatch(new RegExp(`color:\\s*${LIT}`))
      expect(part).not.toMatch(/background(?:-color)?\s*:/)
      expect(part).not.toMatch(/opacity\s*:/)
      expect(part).not.toMatch(/border(?:-[a-z]+)?-color\s*:/)
    }
  })

  it('keeps a disabled bar grey and still, including on hover', () => {
    const disabled = rulePart(PART_CSS, '.rollback-bar[aria-disabled="true"]')
    expect(disabled).toMatch(/cursor:\s*default/)
    const hover = rulePart(PART_CSS, '.rollback-bar[aria-disabled="true"]:hover')
    expect(hover).toMatch(/color:\s*var\(--text-3\)/)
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
    expect(partRules.some(rule => new RegExp(`color:\\s*${BLUE}`).test(rule.body))).toBe(true)
    for (const css of [PART_CSS, ASSEMBLY_CSS]) {
      for (const rule of rulesFor(css, '.feature-item.dragging')) {
        expect(rule.body, rule.selector).not.toMatch(/opacity:\s*(?:0\b|0?\.[0-9]+)/)
        expect(rule.body, rule.selector).not.toMatch(/background(?:-color)?\s*:/)
        expect(rule.body, rule.selector).toMatch(/cursor:\s*grabbing/)
        expect(rule.body, rule.selector).toMatch(new RegExp(`color:\\s*${BLUE}`))
      }
    }
    // The held row outranks the state colours by one class, and the presence
    // fade names it out, so a held rolled-back or hidden row stays whole.
    expect(PART_CSS).toMatch(/\.features-list \.feature-item\.dragging\s*\{/)
    expect(PART_CSS).toMatch(/\.feature-item:is\(\.invisible, \.rolled-back\):not\(\.dragging\)/)
  })

  it('leaves the drop marker to the pick chips', () => {
    // The preview order replaced the feature row's edge line; only the pick
    // chips, whose reorder is a different list, still carry a drop-target
    // class, and they style it in their own sheet.
    for (const css of [PART_CSS, ASSEMBLY_CSS]) {
      for (const selector of allSelectors(css)) {
        expect(selector, selector).not.toMatch(/\.drop-target-(?:top|bottom)\b/)
      }
    }
    expect(PICK_CHIP_CSS).toMatch(/\.feature-pick-chip-item\.drop-target-top/)
    expect(PICK_CHIP_CSS).toMatch(/\.feature-pick-chip-item\.drop-target-bottom/)
  })

  it('gates every feature-row hover rule on no active drag', () => {
    const hoverSelectors = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|\n)([^{}]+)\{/g)]
      .flatMap(m => m[1].split(',').map(s => s.trim()))
      .filter(s => s.includes('.feature-item') && s.includes(':hover'))
    // Part.css owns the row hover; the assembly sheet has none of its own now,
    // but one added there is held to the same gate.
    expect(hoverSelectors(PART_CSS).length).toBeGreaterThan(0)
    for (const css of [PART_CSS, ASSEMBLY_CSS]) {
      for (const selector of hoverSelectors(css)) {
        expect(selector, selector).toContain(NO_HOVER_GATE)
      }
    }
  })
})
