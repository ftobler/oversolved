// @vitest-environment node
// The chip look is CSS-only, so a DOM test in jsdom cannot see it. Read the one
// sheet that owns the chip (components/sketch/PickChip.css) plus the sheets of
// its hosts: a second scoped copy in the bug report used to bring wrapping back
// even after the part sheet was fixed, and a `font: inherit` on the mate chip
// once overrode the shell's 12px.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(__dirname, '..', '..')

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

function ruleOf(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(stripComments(css))
  if (match === null) throw new Error(`missing rule for ${selector}`)
  return match[1]
}

function declarationsOf(block: string): Map<string, string> {
  return new Map(
    block.split(';')
      .map((declaration) => declaration.trim())
      .filter((declaration) => declaration !== '')
      .map((declaration) => {
        const colon = declaration.indexOf(':')
        return [declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim()] as const
      }),
  )
}

// The shell itself (also under its second class, `.feature-pick-chip-list`),
// one of its state classes (`.empty`, `.picking`), and nothing whose name only
// starts alike (`-item`, `-empty-text`, `-clear`).
const sizesShell = (selector: string): boolean =>
  selector.split(',').some((part) => /^\.feature-pick-chip(?:-list)?(?:\.[\w-]+)*$/.test(part.trim()))

// MateEditor puts `feature-pick-chip` on the same element as `mate-ref-chip`,
// so the mate sheet is held to the same no-height rule.
const sizesMateShell = (selector: string): boolean =>
  selector.split(',').some((part) => /^\.mate-ref-chip(?:\.[\w-]+)*$/.test(part.trim()))

// A state class is the shell with one class more (`.empty`, `.picking`).
const shellState = (selector: string): boolean =>
  selector.split(',').some((part) => /^\.feature-pick-chip(?:-list)?(?:\.[\w-]+)+$/.test(part.trim()))

// The chip height is a sum of px terms over the chip's own variables (or a
// token that resolves to one), so a tiny term reader compares two declarations
// without a layout engine. A declaration it cannot read throws, which fails
// the test it was asked for.
function lengthPx(expr: string, css: string): number {
  const varPx = (name: string): number => {
    const match = new RegExp(`${name}:\\s*(\\d+(?:\\.\\d+)?)px`).exec(ruleOf(css, '.feature-pick-chip'))
    if (match === null) throw new Error(`missing ${name}`)
    return Number(match[1])
  }
  const values: Record<string, number> = {
    '--pick-chip-h': varPx('--pick-chip-h'),
    '--pick-chip-gap': varPx('--pick-chip-gap'),
    '--h-sm': tokenPx('--h-sm'),
  }
  // Strip the calc() wrapper if there is one; a bare var() or px keeps its paren.
  const sum = expr.startsWith('calc(') && expr.endsWith(')') ? expr.slice('calc('.length, -1) : expr
  return sum.split('+').reduce((total, term) => {
    const product = term.split('*').reduce((factor, token) => {
      const variable = /^var\((--[\w-]+)\)$/.exec(token.trim())
      if (variable !== null) {
        const px = values[variable[1]]
        if (px === undefined) throw new Error(`cannot read the length ${token.trim()} in ${expr}`)
        return factor * px
      }
      const px = /^(\d+(?:\.\d+)?)px$/.exec(token.trim())
      if (px !== null) return factor * Number(px[1])
      // A bare number only scales the term beside it (2 * var(--x)).
      const scale = /^\d+(?:\.\d+)?$/.exec(token.trim())
      if (scale !== null) return factor * Number(scale[0])
      throw new Error(`cannot read the length ${token.trim()} in ${expr}`)
    }, 1)
    return total + product
  }, 0)
}

// The shared token sheet defines --h-sm once, so a min-height written with it
// is still a length this reader can compare against the chip's own floor.
function tokenPx(name: string): number {
  const match = new RegExp(`${name}:\\s*(\\d+(?:\\.\\d+)?)px`).exec(TOKENS_CSS)
  if (match === null) throw new Error(`missing ${name}`)
  return Number(match[1])
}

const ONE_CHIP = 'calc(var(--pick-chip-h) + 2 * var(--pick-chip-gap))'

const CHIP_CSS = readFileSync(join(SRC, 'components/sketch/PickChip.css'), 'utf8')
const TOKENS_CSS = readFileSync(join(SRC, 'components/shared/tokens.css'), 'utf8')
const HOST_SHEETS = [
  ['Part.css', readFileSync(join(SRC, 'pages/Part.css'), 'utf8')],
  ['BugReportPanel.css', readFileSync(join(SRC, 'components/bugReport/BugReportPanel.css'), 'utf8')],
  ['Assembly.css', readFileSync(join(SRC, 'pages/Assembly.css'), 'utf8')],
] as const
const ASSEMBLY_CSS = HOST_SHEETS[2][1]

// Every rule of a sheet, read flat: these sheets have no at-rules, so a
// selector/block pair is the whole structure.
const rulesOf = (css: string) => [...stripComments(css).matchAll(/([^{}]+)\{([^}]*)\}/g)]
  .map(([, selector, block]) => ({ selector: selector.trim(), block }))

const RULES = rulesOf(CHIP_CSS)
const ASSEMBLY_RULES = rulesOf(ASSEMBLY_CSS)

describe('pick chip shell', () => {
  it('stacks chips in a non-wrapping column', () => {
    const rule = ruleOf(CHIP_CSS, '.feature-pick-chip')
    expect(rule).toMatch(/flex-direction:\s*column/)
    expect(rule).toMatch(/flex-wrap:\s*nowrap/)
    expect(rule).not.toMatch(/flex-wrap:\s*wrap/)
  })

  it('shows five chips, then scrolls instead of growing the form', () => {
    // The Lit study's PickChip: five chips and their gaps inside the padding.
    const rule = ruleOf(CHIP_CSS, '.feature-pick-chip')
    expect(rule).toMatch(/max-height:\s*calc\(5 \* var\(--pick-chip-h\) \+ 6 \* var\(--pick-chip-gap\)\)/)
    expect(rule).toMatch(/overflow-y:\s*auto/)
  })

  it('is a flat well with no border, one row tall with one chip', () => {
    const rule = ruleOf(CHIP_CSS, '.feature-pick-chip')
    expect(rule).toMatch(/background:\s*var\(--well\)/)
    expect(rule).not.toMatch(/border\s*:/)
    expect(rule).toMatch(/--pick-chip-h:\s*24px/)
    expect(rule).toMatch(/--pick-chip-gap:\s*2px/)
    expect(rule).toMatch(/padding:\s*var\(--pick-chip-gap\)/)
  })

  it('is never shorter than one chip in its padding, so the first pick does not grow it', () => {
    // A min-height, not a height: in a column flex host `flex: 1` sizes the main
    // axis and ignores `height`, which is how the empty box used to collapse.
    const rule = ruleOf(CHIP_CSS, '.feature-pick-chip')
    expect(rule).toMatch(/min-height:\s*calc\(var\(--pick-chip-h\) \+ 2 \* var\(--pick-chip-gap\)\)/)
    expect(lengthPx(rule.match(/min-height:\s*([^;]+)/)?.[1] ?? '', CHIP_CSS))
      .toBe(lengthPx('var(--pick-chip-h)', CHIP_CSS) + 2 * lengthPx('var(--pick-chip-gap)', CHIP_CSS))
  })

  it('pads an empty slot without a dead height, never shorter than the shell', () => {
    const declarations = declarationsOf(ruleOf(CHIP_CSS, '.feature-pick-chip.empty'))
    expect(declarations.has('height'), '.empty must not size the main axis with height').toBe(false)
    const minHeight = declarations.get('min-height')
    if (minHeight !== undefined) {
      expect(lengthPx(minHeight, CHIP_CSS), '.empty must not shrink the shell')
        .toBeGreaterThanOrEqual(lengthPx(ONE_CHIP, CHIP_CSS))
    }
    // `min-height: var(--h-sm)` states the same 28px floor, so the reader
    // resolves the token instead of refusing a correct declaration.
    expect(lengthPx('var(--h-sm)', CHIP_CSS)).toBeGreaterThanOrEqual(lengthPx(ONE_CHIP, CHIP_CSS))
  })

  it('never sizes the shell, its list class or its state classes with height', () => {
    const shellRules = RULES.filter(rule => sizesShell(rule.selector))
    expect(shellRules.map(rule => rule.selector)).toEqual(
      expect.arrayContaining(['.feature-pick-chip', '.feature-pick-chip.empty', '.feature-pick-chip.picking']),
    )
    // PickChip.tsx puts `feature-pick-chip-list` on the same element, so a
    // height on that class is the same dead height and must be caught.
    expect(sizesShell('.feature-pick-chip-list')).toBe(true)
    expect(sizesShell('.feature-pick-chip-list.empty')).toBe(true)
    expect(sizesShell('.feature-pick-chip-item')).toBe(false)
    for (const rule of shellRules) {
      expect(declarationsOf(rule.block).has('height'), `${rule.selector} declares height`).toBe(false)
    }
  })

  it('never lets a state class pull the shell below one chip', () => {
    const floor = lengthPx(ONE_CHIP, CHIP_CSS)
    const stateRules = RULES.filter(rule => shellState(rule.selector))
    expect(stateRules.map(rule => rule.selector)).toEqual(
      expect.arrayContaining(['.feature-pick-chip.empty', '.feature-pick-chip.picking']),
    )
    for (const rule of stateRules) {
      const minHeight = declarationsOf(rule.block).get('min-height')
      if (minHeight !== undefined) {
        expect(lengthPx(minHeight, CHIP_CSS), `${rule.selector} must not shrink the shell`)
          .toBeGreaterThanOrEqual(floor)
      }
    }
  })

  it('keeps the mate shell and its states off a height too', () => {
    // MateEditor wears both classes on one element, so Assembly.css can shadow
    // the shell's floor with a height the pick sheet never sees.
    const mateShellRules = ASSEMBLY_RULES.filter(rule => sizesMateShell(rule.selector))
    expect(mateShellRules.length).toBeGreaterThan(0)
    for (const rule of mateShellRules) {
      expect(declarationsOf(rule.block).has('height'), `${rule.selector} declares height`).toBe(false)
    }
  })

  it('left-aligns chip text and sizes the shell at 12px', () => {
    const rule = ruleOf(CHIP_CSS, '.feature-pick-chip')
    expect(rule).toMatch(/text-align:\s*left/)
    expect(rule).toMatch(/font-size:\s*12px/)
  })

  it('keeps chip item and empty text at 12px', () => {
    expect(ruleOf(CHIP_CSS, '.feature-pick-chip-item-text')).toMatch(/font-size:\s*12px/)
    expect(ruleOf(CHIP_CSS, '.feature-pick-chip-empty-text')).toMatch(/font-size:\s*12px/)
  })

  it('marks the armed slot with the focus ring drawn inside the box, not an orange tint', () => {
    const rule = ruleOf(CHIP_CSS, '.feature-pick-chip.picking')
    expect(rule).toMatch(/outline:\s*var\(--focus-width\) solid var\(--focus-ring\)/)
    expect(rule).toMatch(/outline-offset:\s*calc\(-1 \* var\(--focus-width\)\)/)
    expect(rule).not.toMatch(/background/)
    expect(CHIP_CSS).not.toMatch(/#ff9800/i)
  })

  it('fills a chip pink and its faults with the warn and error chip fills', () => {
    expect(ruleOf(CHIP_CSS, '.feature-pick-chip-item')).toMatch(/background:\s*var\(--mutation\)/)
    expect(ruleOf(CHIP_CSS, '.feature-pick-chip-item.unresolved')).toMatch(/background:\s*var\(--warn-chip\)/)
    expect(ruleOf(CHIP_CSS, '.feature-pick-chip-item.unresolved .feature-pick-chip-item-text'))
      .toMatch(/text-decoration:\s*line-through/)
    expect(ruleOf(CHIP_CSS, '.feature-pick-chip-item.failed')).toMatch(/background:\s*var\(--error-chip\)/)
    expect(ruleOf(CHIP_CSS, '.feature-pick-chip-item.inactive')).toMatch(/opacity:\s*0\.45/)
    // A fault is a fill, not an outline around the chip.
    expect(stripComments(CHIP_CSS)).not.toMatch(/\.feature-pick-chip-item\.[a-z]+\s*\{[^}]*outline/)
  })

  it('draws the drop target as the white insert line, not a cyan border', () => {
    expect(CHIP_CSS).toMatch(/background:\s*var\(--insert-line\)/)
    expect(CHIP_CSS).not.toMatch(/#4fc3f7/i)
  })

  it('sets the base tag in the small type, sentence case', () => {
    const rule = ruleOf(CHIP_CSS, '.feature-pick-chip-item-tag')
    expect(rule).toMatch(/font:\s*var\(--text-small-strong\)/)
    expect(rule).not.toMatch(/text-transform/)
  })

  it.each(HOST_SHEETS)('%s keeps no copy of the chip rules', (_name, css) => {
    expect(stripComments(css)).not.toMatch(/\.feature-pick-(?:chip|clear)[\w-]*[^{}]*\{/)
  })

  it('the mate arm button left-aligns its own text against the UA button rule', () => {
    expect(ruleOf(ASSEMBLY_CSS, '.mate-ref-arm')).toMatch(/text-align:\s*left/)
  })

  it('the mate sheet never sizes chip text', () => {
    // Comments are stripped so prose about font size is not read as a
    // declaration. Scanning from each class token to its block close also
    // catches rules nested in an at-rule, which a flat selector/block pair misses.
    const css = stripComments(ASSEMBLY_CSS)
    const chipRule = /mate-ref-chip|mate-ref-arm/g
    let match: RegExpExecArray | null
    let checked = 0
    while ((match = chipRule.exec(css)) !== null) {
      const close = css.indexOf('}', match.index)
      if (close === -1) continue
      checked += 1
      const declaration = css.slice(match.index, close)
      expect(declaration).not.toMatch(/font-size\s*:/)
      expect(declaration).not.toMatch(/(^|[;{\s])font\s*:/)
    }
    expect(checked).toBeGreaterThan(0)
  })
})
