// The Lit Dialog as the app draws it (design/ui-style-lit/components/Dialog,
// user 2026-12-05): an opaque 24px-radius surface padded space-5, a 48px band
// from the top edge to the header hairline, the head icon and the close button
// square in their corners, and h-md fields and footer buttons. jsdom applies no
// stylesheet, so the rules are read from the sheet and the geometry is summed
// from the tokens they name.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const SRC = join(__dirname, '../../..')
const read = (path: string) => readFileSync(join(SRC, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const SHELL = read('components/dialogs/Dialog.css')
const TOKENS = read('components/shared/tokens.css')
const DIALOG_TSX = readFileSync(join(SRC, 'components/dialogs/Dialog.tsx'), 'utf8')

const TEXT_FIELD =
  ".dialog-component input:where(:not([type='radio'], [type='checkbox'], [type='range'], [type='file']))"

// The shell's phone layout: a screen too narrow or too short to spend 20dvh on
// empty space above the dialog.
const PHONE_QUERY = '@media (max-width: 480px), (max-height: 640px)'

// The declarations of the first rule whose selector is exactly `selector`.
function declarationsIn(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = source.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`))
  expect(match, `${selector} rule`).not.toBeNull()
  return match![1]
}

function declarationIn(source: string, selector: string, property: string): string {
  const match = new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+);`).exec(declarationsIn(source, selector))
  expect(match, `${property} in ${selector}`).not.toBeNull()
  return match![1].trim()
}

const rule = (selector: string) => declarationsIn(SHELL, selector)
const declaration = (selector: string, property: string) => declarationIn(SHELL, selector, property)

// The rules written inside the phone media block, so its overrides are read
// where they are written rather than as the desktop rules they override.
function phoneRules(): string {
  const start = SHELL.indexOf(PHONE_QUERY)
  expect(start, `${PHONE_QUERY} in Dialog.css`).toBeGreaterThanOrEqual(0)
  const open = SHELL.indexOf('{', start)
  let depth = 0
  for (let i = open; i < SHELL.length; i++) {
    if (SHELL[i] === '{') depth += 1
    else if (SHELL[i] === '}') {
      depth -= 1
      if (depth === 0) return SHELL.slice(open + 1, i)
    }
  }
  throw new Error(`unbalanced ${PHONE_QUERY} in Dialog.css`)
}

function px(token: string): number {
  const match = new RegExp(`${token}:\\s*(\\d+)px;`).exec(TOKENS)
  expect(match, `${token} in tokens.css`).not.toBeNull()
  return Number(match![1])
}

describe('dialog shell CSS', () => {
  it('draws the surface opaque at the dialog radius, padded space-5', () => {
    expect(declaration('.dialog-component', 'background')).toBe('var(--surface)')
    expect(declaration('.dialog-component', 'border-radius')).toBe('var(--radius-surface)')
    expect(declaration('.dialog-component', 'padding')).toBe('var(--space-5)')
    expect(declaration('.dialog-component', 'box-shadow')).toBe('var(--shadow-float)')
    expect(declaration('.dialog-component-overlay', 'background')).toBe('var(--scrim)')
  })

  it('pulls the head into the padding so the band to the hairline is 48px', () => {
    expect(declaration('.dialog-component-header', 'height')).toBe('var(--h-sm)')
    expect(declaration('.dialog-component-header', 'margin'))
      .toBe('calc(-1 * var(--space-2)) calc(-1 * var(--space-1)) var(--space-2)')
    const band = px('--space-5') - px('--space-2') + px('--h-sm') + px('--space-2')
    expect(band).toBe(48)
  })

  it('sets the head icon and the close button square in their corners', () => {
    expect(declaration('.dialog-component-icon', 'font-size')).toBe('20px')
    expect(declaration('.dialog-component-close-btn', 'width')).toBe('var(--h-sm)')
    expect(declaration('.dialog-component-close-btn', 'height')).toBe('var(--h-sm)')
    expect(declaration('.dialog-component-close-btn', 'margin-right')).toBe('calc(-1 * var(--space-1))')
    // Both centres sit as far from the side edge as from the top edge.
    const down = px('--space-5') - px('--space-2') + px('--h-sm') / 2
    const iconIn = px('--space-5') - px('--space-1') + 20 / 2
    const closeIn = px('--space-5') - px('--space-1') - px('--space-1') + px('--h-sm') / 2
    expect([down, iconIn, closeIn]).toEqual([26, 26, 26])
  })

  it('draws the hairline full bleed under the head, content space-4 below it', () => {
    expect(declaration('.dialog-component-divider', 'height')).toBe('1px')
    expect(declaration('.dialog-component-divider', 'background')).toBe('var(--edge)')
    expect(declaration('.dialog-component-divider', 'margin'))
      .toBe('0 calc(-1 * var(--space-5)) var(--space-4)')
    const order = ['dialog-component-header', 'dialog-component-divider', 'dialog-component-body']
      .map(name => DIALOG_TSX.indexOf(`className="${name}"`))
    expect(order.every(index => index >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('makes fields and footer buttons h-md at the control radius', () => {
    expect(declaration(TEXT_FIELD, 'height')).toBe('var(--h-md)')
    expect(declaration(TEXT_FIELD, 'border-radius')).toBe('var(--radius-control)')
    expect(declaration(TEXT_FIELD, 'background')).toBe('var(--well)')
    expect(declaration(TEXT_FIELD, 'border')).toBe('none')
    expect(declaration('.dialog-component-buttons .btn', 'height')).toBe('var(--h-md)')
    expect(declaration('.dialog-component-buttons .btn', 'border-radius')).toBe('var(--radius-control)')
    expect(px('--h-md')).toBe(36)
  })

  it('takes its type from the scale: 16px title, 14px body and controls', () => {
    expect(declaration('.dialog-component-title', 'font')).toBe('var(--text-title)')
    expect(declaration('.dialog-component', 'font')).toBe('var(--text-body)')
    expect(declaration(TEXT_FIELD, 'font')).toBe('var(--text-body)')
    expect(declaration('.dialog-component-buttons .btn', 'font')).toBe('var(--text-body-strong)')
  })

  it('draws the primary in the lit accent finish and the rest as flat control fills', () => {
    expect(declaration('.dialog-component-buttons .btn-primary', 'background'))
      .toBe('linear-gradient(var(--accent-top), var(--accent-bottom))')
    expect(declaration('.dialog-component-buttons .btn-primary', 'box-shadow')).toBe('var(--shadow-lit-color)')
    expect(declaration('.dialog-component-buttons .btn-primary', 'color')).toBe('var(--on-accent)')
    expect(declaration('.dialog-component-buttons .btn-secondary', 'background')).toBe('var(--control)')
    expect(rule('.dialog-component-buttons .btn-secondary')).not.toMatch(/box-shadow/)
  })

  // vh on a phone is the large viewport, the one with the toolbars hidden. A
  // dialog measured in it reaches under the address bar, and its footer sits
  // off screen; dvh follows the chrome showing and hiding.
  it('never extends past the visible viewport', () => {
    expect(declaration('.dialog-component', 'max-height')).toBe('calc(80dvh - var(--space-4))')
    expect(declaration('.dialog-component-overlay', 'padding-top')).toBe('20dvh')
    // No bare vh anywhere in the shell, so a later rule cannot reintroduce the
    // large viewport behind the dvh ones.
    expect(SHELL).not.toMatch(/\d+vh\b/)
  })

  it('fills a phone screen edge to edge with a space-4 margin', () => {
    const phone = phoneRules()
    expect(declarationIn(phone, '.dialog-component-overlay', 'align-items')).toBe('center')
    expect(declarationIn(phone, '.dialog-component-overlay', 'padding')).toBe('var(--space-4)')
    expect(declarationIn(phone, '.dialog-component', 'width')).toBe('100%')
    expect(declarationIn(phone, '.dialog-component', 'max-height')).toBe('100%')
    expect(declarationIn(phone, '.dialog-component', 'padding')).toBe('var(--space-4)')
    // The full-bleed hairline follows the narrower padding.
    expect(declarationIn(phone, '.dialog-component-divider', 'margin'))
      .toBe('0 calc(-1 * var(--space-4)) var(--space-4)')
    expect(declarationIn(phone, '.dialog-component-buttons', 'flex-wrap')).toBe('wrap')
    // No 20dvh of empty space above a centred dialog.
    expect(phone).not.toMatch(/padding-top/)
  })

  // The fit relies on this split: the box is clamped to the viewport, the head
  // and the footer keep their height, and only the copy scrolls. A restyle that
  // let the footer shrink or scroll would hide OK off a phone screen.
  it('only the body scrolls', () => {
    for (const selector of ['.dialog-component-header', '.dialog-component-divider', '.dialog-component-buttons']) {
      expect(declaration(selector, 'flex')).toBe('none')
    }
    expect(declaration('.dialog-component-body', 'flex')).toBe('1')
    expect(declaration('.dialog-component-body', 'min-height')).toBe('0')
    expect(declaration('.dialog-component-body', 'overflow-y')).toBe('auto')
  })
})
